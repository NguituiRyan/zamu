import type { ZamuConfig } from './config.ts';
import type { Ledger } from './ledger.ts';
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
  const { config, deps, resume = true } = options;
  await acquireLock(deps.lockPath, { pid: deps.pid, startedAt: deps.clock().toISOString(), isAlive: deps.isAlive });
  try {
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
    if (found === undefined) await startNight(run);
    else await noteRestart(run);
    const exit = await work(run);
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
    log,
    totalMs: (store.ledger().refusals?.minutes ?? 0) * 60_000,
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
  await planAndRecord(run, await run.deps.sonar.openIssues());
}

async function work(run: ShiftRun): Promise<Exit> {
  for (;;) {
    if (stopping(run)) return { kind: 'stopped' };
    if (ended(run)) return { kind: 'ended', reason: 'the shift time ran out' };
    if (capReached(run)) return { kind: 'ended', reason: `the spending cap of $${run.config.shift.maxUsd} was reached` };
    const ticket = run.store.nextTicket();
    if (ticket === undefined) {
      await patrol(run);
      continue;
    }
    if ((await workTicket(ticketContext(run), ticket)) === 'stopped') return { kind: 'stopped' };
  }
}

async function finishNight(run: ShiftRun, reason: string): Promise<void> {
  const finishedAt = run.deps.clock().toISOString();
  const ledger: Ledger = await run.store.update((draft) => {
    draft.finishedAt = finishedAt;
    draft.costUsd = spentUsd(run);
  });
  await run.log.write('system', `shift over: ${reason}`);
  await run.deps.report(run.dir, ledger);
}
