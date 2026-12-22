import { runAttempt, type AttemptDeps } from './crew/ticket-workflow.ts';
import type { Crew } from './crew/agents.ts';
import type { ZamuConfig } from './config.ts';
import type { Lessons } from './lessons.ts';
import type { Ledger, LedgerStore, MorningPullRequest } from './ledger.ts';
import type { NightLog } from './night-log.ts';
import type { Sonar } from './sonar.ts';
import type { Fundi, FixInput, FundiResult } from './tirion.ts';
import { NETWORK_WAIT_MS, type TicketContext } from './shift-tickets.ts';
import type { RefusalWait } from './shift-refusal.ts';

export interface ShiftDeps {
  clock: () => Date;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  pid: number;
  isAlive: (pid: number) => boolean;
  lockPath: string;
  runsDir: string;
  crew: Crew;
  sonar: Pick<Sonar, 'openIssues' | 'totals' | 'untested'>;
  attempt: AttemptDeps;
  report: (dir: string, ledger: Ledger) => Promise<void>;
  // Opens or updates the morning pull request; undefined when the night branch is not ahead of the default branch.
  morning?: (ledger: Ledger) => Promise<MorningPullRequest | undefined>;
  lessons?: Lessons;
  // An outside stop, such as a test or a parent process, that ends the shift as a signal does.
  stop?: AbortSignal;
  echo?: (line: string) => void;
  secrets?: readonly string[];
  networkWaitMs?: number;
  nightId?: string;
}

// What the shift adds on top of the crew's own spend: Tirion's cost and the session of its last call.
export interface Meter {
  fundiUsd: number;
  session?: string;
  sessions: Record<string, number>;
}

export interface ShiftRun {
  config: ZamuConfig;
  deps: ShiftDeps;
  dir: string;
  store: LedgerStore;
  log: NightLog;
  control: AbortController;
  attempt: AttemptDeps;
  refusal: RefusalWait;
  network: { failures: number };
  // Spend already in the ledger when this process started.
  spendBase: number;
  meter: Meter;
}

export function meterFundi(fundi: Fundi, meter: Meter): Fundi {
  return {
    async fix(input: FixInput): Promise<FundiResult> {
      const result = await fundi.fix(input);
      // Tirion reports a session's total cost, so only the part above what is already booked is new.
      const booked = meter.sessions[result.session] ?? 0;
      meter.fundiUsd += Math.max(0, result.costUsd - booked);
      meter.sessions[result.session] = Math.max(booked, result.costUsd);
      meter.session = result.session;
      return result;
    },
  };
}

export function spentUsd(run: ShiftRun): number {
  return run.spendBase + run.deps.crew.spendUsd() + run.meter.fundiUsd;
}

export function stopping(run: ShiftRun): boolean {
  return run.control.signal.aborted;
}

function endsAt(run: ShiftRun): number {
  return Date.parse(run.store.ledger().endsAt);
}

export function ended(run: ShiftRun): boolean {
  return run.deps.clock().getTime() >= endsAt(run);
}

export function msLeft(run: ShiftRun): number {
  return Math.max(0, endsAt(run) - run.deps.clock().getTime());
}

export function capReached(run: ShiftRun): boolean {
  return spentUsd(run) >= run.config.shift.maxUsd;
}

export function ticketContext(run: ShiftRun): TicketContext {
  return {
    store: run.store,
    dir: run.dir,
    log: run.log,
    stop: run.control.signal,
    clock: run.deps.clock,
    sleep: run.deps.sleep,
    repo: run.config.target.repo,
    maxAttempts: run.config.shift.maxAttempts,
    attemptDeps: run.attempt,
    runAttempt,
    lessons: run.deps.lessons,
    networkWaitMs: run.deps.networkWaitMs ?? NETWORK_WAIT_MS,
    spentUsd: () => spentUsd(run),
    sessions: () => run.meter.sessions,
    takeSession: () => {
      const session = run.meter.session;
      run.meter.session = undefined;
      return session;
    },
    network: run.network,
    refusal: run.refusal,
  };
}
