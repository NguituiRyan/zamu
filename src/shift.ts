import type { ZamuConfig } from './config.ts';
import { createNightLog, type NightLog } from './night-log.ts';
import { patrol } from './shift-patrol.ts';
import { acquireLock, releaseLock } from './shift-lock.ts';
import { createNight, noteRestart, openNight, type Night } from './shift-night.ts';
import { planAndRecord } from './shift-plan.ts';
import { createRefusalWait } from './shift-refusal.ts';
import { capReached, ended, meterFundi, spentUsd, stopping, ticketContext, type Meter, type ShiftDeps, type ShiftRun } from './shift-run.ts';
import { workTicket } from './shift-tickets.ts';

export type { ShiftDeps } from './shift-run.ts';

export interface RunShiftOptions {
  config: ZamuConfig;
  deps: ShiftDeps;
  // Picks up the newest night that did not finish; false always starts a new night.
  resume?: boolean;
  // Makes the working copy ready. It runs under the shift lock, so a second start cannot disturb the first.
  prepare?: () => Promise<void>;
}

export interface ShiftResult {
  nightId: string;
  // False when a stop came before the night's end; the state is left as it is for the next run.
  finished: boolean;
}

type Exit = { kind: 'stopped' } | { kind: 'ended'; reason: string };

// Runs one shift under the lock: resumes or starts the night, works its tickets, patrols when
// nothing is left, and writes the report when the shift ends.
export async function runShift(options: RunShiftOptions): Promise<ShiftResult> {
  const { config, deps, resume = true, prepare } = options;
  await acquireLock(deps.lockPath, { pid: deps.pid, startedAt: deps.clock().toISOString(), isAlive: deps.isAlive });
  try {
    await prepare?.();
    return await runLocked(config, deps, resume);
  } finally {
    await releaseLock(deps.lockPath, deps.pid);
  }
}

async function runLocked(config: ZamuConfig, deps: ShiftDeps, resume: boolean): Promise<ShiftResult> {
  const found = resume ? await openNight(deps.runsDir) : undefined;
  const night = found ?? (await createNight(deps, config, deps.clock()));
  const log = createNightLog({ dir: night.dir, clock: deps.clock, echo: deps.echo, secrets: deps.secrets });
  const run = buildRun(config, deps, night, log);
  const dispose = stopOnSignals(run);
  try {
    // A night that ended before a crash only runs its closing steps again: it plans nothing and works on no ticket.
    const closing = found !== undefined && run.store.ledger().finishedAt !== undefined;
    if (found === undefined) await startNight(run);
    else if (closing) await run.log.write('system', 'the night had ended before a crash; only its closing steps run again');
    else await noteRestart(run);
    const exit: Exit = closing ? { kind: 'ended', reason: 'the shift time ran out' } : await work(run);
    if (exit.kind === 'ended') await finishNight(run, exit.reason);
    return { nightId: run.store.ledger().nightId, finished: exit.kind === 'ended' };
  } finally {
    dispose();
  }
}

function buildRun(config: ZamuConfig, deps: ShiftDeps, night: Night, log: NightLog): ShiftRun {
  const { store } = night;
  const meter: Meter = { fundiUsd: 0, sessions: { ...store.ledger().sessionCosts } };
  const control = new AbortController();
  deps.stop?.addEventListener('abort', () => control.abort());
  const refusal = createRefusalWait({
    clock: deps.clock,
    sleep: deps.sleep,
    stop: control.signal,
    log,
    totalMs: (store.ledger().refusals?.minutes ?? 0) * 60_000,
    msLeft: () => Math.max(0, Date.parse(store.ledger().endsAt) - deps.clock().getTime()),
    onWait: async (totalMs, reason) => {
      await store.update((draft) => {
        draft.refusals = { minutes: Math.round(totalMs / 60_000), reason };
      });
    },
  });
  return {
    config,
    deps,
    dir: night.dir,
    store,
    log,
    control,
    attempt: { ...deps.attempt, fundi: meterFundi(deps.attempt.fundi, meter) },
    refusal,
    network: { failures: 0 },
    spendBase: store.ledger().costUsd,
    meter,
  };
}

// A signal ends the shift at once: the state stays as it is, so the next run resumes it.
function stopOnSignals(run: ShiftRun): () => void {
  const handlers = new Map<NodeJS.Signals, () => void>();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = (): void => {
      void run.log.write('system', `stopped by ${signal}; state left as it is`);
      run.control.abort();
    };
    handlers.set(signal, handler);
    process.on(signal, handler);
  }
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  };
}

async function startNight(run: ShiftRun): Promise<void> {
  const ledger = run.store.ledger();
  await run.log.write('system', `night ${ledger.nightId} starts; the shift ends at ${ledger.endsAt}`);
  if (ledger.baseline === undefined) await run.log.write('system', 'SonarQube was not read at the start; the report shows what it can');
  await planFirst(run);
}

// The first plan. A SonarQube or planning error is logged and the patrol tries again; nothing is marked seen.
async function planFirst(run: ShiftRun): Promise<void> {
  try {
    await planAndRecord(run, await run.deps.sonar.openIssues());
  } catch (error) {
    await run.log.write('system', `planning failed; the patrol tries again in ${run.config.shift.patrolMinutes} minutes: ${messageOf(error)}`);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function work(run: ShiftRun): Promise<Exit> {
  let capped = false;
  for (;;) {
    if (stopping(run)) return { kind: 'stopped' };
    if (ended(run)) return { kind: 'ended', reason: 'the shift time ran out' };
    if (capReached(run)) {
      if (!capped) await noteCap(run);
      capped = true;
      await patrol(run, { plan: false });
      continue;
    }
    const ticket = run.store.nextTicket();
    if (ticket === undefined) {
      await patrol(run);
      continue;
    }
    if ((await workTicket(ticketContext(run), ticket)) === 'stopped') return { kind: 'stopped' };
  }
}

// Logs the cap once and records when it was reached; the shift goes on without tickets or model calls.
async function noteCap(run: ShiftRun): Promise<void> {
  const at = run.deps.clock().toISOString();
  await run.store.update((draft) => {
    if (draft.capReachedAt === undefined) draft.capReachedAt = at;
  });
  await run.log.write('system', `the spending cap of $${run.config.shift.maxUsd} was reached; no more tickets or model calls, the patrol goes on without a model`);
}

async function finishNight(run: ShiftRun, reason: string): Promise<void> {
  const finishedAt = run.deps.clock().toISOString();
  await run.store.update((draft) => {
    if (draft.finishedAt === undefined) draft.finishedAt = finishedAt;
    draft.costUsd = spentUsd(run);
  });
  await refreshLatest(run);
  await openMorning(run);
  await run.log.write('system', `shift over: ${reason}`);
  await run.deps.report(run.dir, run.store.ledger());
  await run.store.update((draft) => {
    draft.closedAt = run.deps.clock().toISOString();
  });
}

// The last SonarQube figures; when SonarQube cannot be read, the last known figures stand.
async function refreshLatest(run: ShiftRun): Promise<void> {
  try {
    const totals = await run.deps.sonar.totals();
    await run.store.update((draft) => {
      draft.latest = { issues: totals.issues, debtMinutes: totals.debtMinutes, coverage: totals.coverage };
    });
  } catch (error) {
    await run.log.write('system', `SonarQube totals not read at the end; the last known figures stand: ${messageOf(error)}`);
  }
}

// The one morning pull request for the night branch. A failure is logged and the report is still written.
async function openMorning(run: ShiftRun): Promise<void> {
  if (run.deps.morning === undefined) return;
  try {
    const pull = await run.deps.morning(run.store.ledger());
    if (pull === undefined) {
      await run.log.write('system', 'the night branch is not ahead of the default branch; no morning pull request');
      return;
    }
    await run.store.update((draft) => {
      draft.morningPullRequest = pull;
    });
    await run.log.write('system', `morning pull request #${pull.number}: ${pull.url}`);
  } catch (error) {
    await run.log.write('system', `the morning pull request was not opened: ${messageOf(error)}`);
  }
}
