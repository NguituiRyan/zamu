import type { AttemptDeps, AttemptResult, runAttempt as RunAttempt } from './crew/ticket-workflow.ts';
import type { GitHub } from './github.ts';
import type { Lessons } from './lessons.ts';
import type { LedgerStore, Ticket, TicketStatus } from './ledger.ts';
import type { NightLog } from './night-log.ts';
import { isModelWait, isRefusal } from './refusal.ts';
import { endRefusal, waitForRefusal, type RefusalWait } from './shift-refusal.ts';
import { join } from 'node:path';

export const NETWORK_FAILURES_BEFORE_WAIT = 3;
export const NETWORK_WAIT_MS = 5 * 60_000;

// What git, gh and Node print when a connection drops.
const NETWORK_ERROR =
  /network|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up|unreachable|Could not resolve host|error connecting to|Connection was reset|Failed to connect to|TLS connection|HTTP (?:502|503|504)/i;
// A git or gh command that timed out. A check of the target that times out is not a network failure.
const GIT_OR_GH_TIMEOUT = /\b(?:git|gh)\b[^\n]*timed out/i;

export interface TicketContext {
  store: LedgerStore;
  dir: string;
  log: NightLog;
  stop: AbortSignal;
  clock: () => Date;
  sleep: (ms: number) => Promise<void>;
  repo: string;
  maxAttempts: number;
  attemptDeps: AttemptDeps;
  runAttempt: typeof RunAttempt;
  lessons?: Lessons;
  networkWaitMs: number;
  // Total spend so far in this night, across restarts.
  spentUsd: () => number;
  // The per-session costs already booked, saved with the ledger.
  sessions?: () => Record<string, number>;
  // The session of the last model call this attempt made, returned once.
  takeSession: () => string | undefined;
  // Consecutive network failures; reset by any attempt that ends without one.
  network: { failures: number };
  // Waits out a model refusal; the ticket stays working and is tried again.
  refusal: RefusalWait;
}

export function checkpointPath(dir: string, ticket: Ticket, attempt: number): string {
  return join(dir, 'checkpoints', `${ticket.id}-${attempt}.json`);
}

export function isNetworkError(reason: string): boolean {
  if (/checks failed/i.test(reason)) return false;
  return NETWORK_ERROR.test(reason) || GIT_OR_GH_TIMEOUT.test(reason);
}

async function editTicket(ctx: TicketContext, id: string, change: (ticket: Ticket) => void): Promise<Ticket> {
  const ledger = await ctx.store.update((draft) => {
    const found = draft.tickets.find((ticket) => ticket.id === id);
    if (found) change(found);
    draft.costUsd = ctx.spentUsd();
    if (ctx.sessions) draft.sessionCosts = { ...ctx.sessions() };
  });
  const ticket = ledger.tickets.find((item) => item.id === id);
  if (ticket === undefined) throw new Error(`unknown ticket ${id}`);
  return ticket;
}

// Books what this attempt cost and the session that made its model calls.
function recordAttempt(ctx: TicketContext, cost: number): (ticket: Ticket) => void {
  const session = ctx.takeSession();
  return (ticket) => {
    ticket.costUsd += cost;
    if (session !== undefined && !ticket.tirionSessions.includes(session)) ticket.tirionSessions.push(session);
  };
}

// Saves the spend so far, so a crash loses at most the model call that was running.
async function saveSpend(ctx: TicketContext): Promise<void> {
  await ctx.store.update((draft) => {
    draft.costUsd = ctx.spentUsd();
    if (ctx.sessions) draft.sessionCosts = { ...ctx.sessions() };
  });
}

// A save of the spend that fails is one log line; the next step saves it again, and the attempt and night go on.
async function trySaveSpend(ctx: TicketContext): Promise<void> {
  try {
    await saveSpend(ctx);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await ctx.log.write('system', `the cost so far could not be saved: ${reason}; the next step saves it`);
  }
}

// A write is handled at once, so its rejection cannot go unhandled while the attempt runs; Promise.all still reports it after the attempt.
function keep(writes: Promise<void>[], write: Promise<void>): void {
  write.catch(() => undefined);
  writes.push(write);
}

async function startTicket(ctx: TicketContext, ticket: Ticket): Promise<Ticket> {
  if (ticket.status !== 'todo') return ticket;
  const now = ctx.clock().toISOString();
  return editTicket(ctx, ticket.id, (item) => {
    item.status = 'working';
    item.attempt = 1;
    item.startedAt = now;
  });
}

async function notifyPark(github: GitHub, ticket: Ticket, reason: string): Promise<void> {
  const pr = await github.find(ticket.branch);
  if (pr === undefined) return;
  await github.label(pr.number, 'needs-you');
  await github.comment(pr.number, `Parked: ${reason}`);
}

// A courtesy (a note on the pull request, a lesson for later) never changes a ticket's outcome: a failure is one log line.
async function courtesy(ctx: TicketContext, what: string, work: () => Promise<unknown> | undefined): Promise<void> {
  try {
    await work();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await ctx.log.write('system', `could not ${what}; the ticket keeps its status: ${reason}`);
  }
}

async function finish(
  ctx: TicketContext,
  ticket: Ticket,
  status: Extract<TicketStatus, 'landed' | 'parked'>,
  reason: string,
  cost: number,
  notify: boolean,
): Promise<void> {
  const now = ctx.clock().toISOString();
  const book = recordAttempt(ctx, cost);
  await editTicket(ctx, ticket.id, (item) => {
    book(item);
    item.status = status;
    item.outcome = reason;
    item.finishedAt = now;
  });
  if (notify) await courtesy(ctx, 'tell the pull request', () => notifyPark(ctx.attemptDeps.github, ticket, reason));
  await courtesy(ctx, 'remember the lesson', () =>
    ctx.lessons?.remember({ rule: ticket.rule, outcome: status, note: reason, repo: ctx.repo }),
  );
  await ctx.log.write('crew', `${ticket.id} ${status}: ${reason}`);
}

async function sendBack(ctx: TicketContext, ticket: Ticket, reason: string, cost: number): Promise<void> {
  const book = recordAttempt(ctx, cost);
  const next = await editTicket(ctx, ticket.id, (item) => {
    book(item);
    item.attempt += 1;
    item.outcome = reason;
  });
  await ctx.log.write('crew', `${ticket.id} sent back, attempt ${next.attempt} starts: ${reason}`);
}

// The pull request is written to the ticket as soon as the attempt names it, so the ledger and report link it.
async function linkPullRequest(ctx: TicketContext, ticket: Ticket, result: AttemptResult): Promise<void> {
  if (result.pr === undefined) return;
  await editTicket(ctx, ticket.id, (item) => {
    item.pr = result.pr;
    item.prUrl = result.prUrl;
  });
}

async function afterResult(ctx: TicketContext, ticket: Ticket, result: AttemptResult, cost: number): Promise<void> {
  await linkPullRequest(ctx, ticket, result);
  if (result.outcome === 'landed') return finish(ctx, ticket, 'landed', result.reason, cost, false);
  if (result.outcome === 'parked') return finish(ctx, ticket, 'parked', result.reason, cost, false);
  if (ticket.attempt < ctx.maxAttempts) return sendBack(ctx, ticket, result.reason, cost);
  return finish(
    ctx,
    ticket,
    'parked',
    `after ${ticket.attempt} attempts: ${result.reason}`,
    cost,
    true,
  );
}

async function afterFailure(ctx: TicketContext, ticket: Ticket, error: unknown, cost: number): Promise<void> {
  const reason = error instanceof Error ? error.message : String(error);
  if (isRefusal(reason) || isModelWait(error)) {
    // A refusal is not a failed attempt: the ticket stays working and no attempt is used up.
    const book = recordAttempt(ctx, cost);
    await editTicket(ctx, ticket.id, book);
    await waitForRefusal(ctx.refusal, reason);
    return;
  }
  if (!isNetworkError(reason)) {
    ctx.network.failures = 0;
    await endRefusal(ctx.refusal);
    return finish(ctx, ticket, 'parked', reason, cost, true);
  }
  ctx.network.failures += 1;
  const book = recordAttempt(ctx, cost);
  await editTicket(ctx, ticket.id, book);
  await ctx.log.write('crew', `${ticket.id} lost the network (${ctx.network.failures} in a row): ${reason}`);
  if (ctx.network.failures < NETWORK_FAILURES_BEFORE_WAIT) return;
  ctx.network.failures = 0;
  await ctx.log.write('system', `waiting ${NETWORK_WAIT_MS / 60_000} minutes before trying ${ticket.id} again`);
  await ctx.sleep(ctx.networkWaitMs);
}

// Runs one attempt of a ticket and books the result. The ticket stays working when the network fails,
// so the next pass resumes it from its checkpoint.
export async function workTicket(ctx: TicketContext, ticket: Ticket): Promise<'continue' | 'stopped'> {
  const started = await startTicket(ctx, ticket);
  const writes: Promise<void>[] = [];
  let saved: Promise<void> = Promise.resolve();
  const before = ctx.spentUsd();
  let result: AttemptResult;
  try {
    result = await ctx.runAttempt({
      ticket: started,
      attempt: started.attempt,
      feedback: started.attempt > 1 ? started.outcome : undefined,
      checkpointFile: checkpointPath(ctx.dir, started, started.attempt),
      deps: ctx.attemptDeps,
      onStep: (line, data) => {
        keep(writes, ctx.log.write('crew', line, data));
        saved = saved.then(() => trySaveSpend(ctx));
        keep(writes, saved);
      },
    });
  } catch (error) {
    await Promise.all(writes);
    if (ctx.stop.aborted) return 'stopped';
    await afterFailure(ctx, started, error, ctx.spentUsd() - before);
    return 'continue';
  }
  await Promise.all(writes);
  ctx.network.failures = 0;
  await endRefusal(ctx.refusal);
  const covered = result.covered;
  if (covered !== undefined) {
    await editTicket(ctx, started.id, (item) => {
      if (item.untested) item.untested.covered = covered;
    });
  }
  await afterResult(ctx, started, result, ctx.spentUsd() - before);
  return 'continue';
}
