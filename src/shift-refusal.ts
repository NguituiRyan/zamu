import type { NightLog } from './night-log.ts';

// A refused model call is retried on this interval; the log speaks once at the start of a refusal
// spell and again every LOG_EVERY_MS while it lasts.
export const REFUSAL_RETRY_MS = 5 * 60_000;
export const REFUSAL_LOG_EVERY_MS = 30 * 60_000;

export interface RefusalWait {
  clock: () => Date;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  // Ends the wait at once when the shift is stopped.
  stop?: AbortSignal;
  log: NightLog;
  // Start of the current refusal spell, undefined when the model answers.
  since?: number;
  lastLogged: number;
  // Minutes waited over the night, across spells, and the last reason.
  totalMs: number;
  reason?: string;
  // Time left in the shift; a wait never sleeps past it.
  msLeft?: () => number;
  // Called after each wait so the ledger keeps the running total.
  onWait?: (totalMs: number, reason: string) => Promise<void>;
}

function minutes(ms: number): number {
  return Math.round(ms / 60_000);
}

export function createRefusalWait(options: Omit<RefusalWait, 'lastLogged' | 'totalMs'> & { totalMs?: number }): RefusalWait {
  return { ...options, lastLogged: 0, totalMs: options.totalMs ?? 0 };
}

// Waits one retry interval after a refused call. The ticket is not failed: the caller tries it again.
export async function waitForRefusal(wait: RefusalWait, reason: string): Promise<void> {
  const start = wait.clock().getTime();
  wait.reason = reason;
  if (wait.since === undefined) {
    wait.since = start;
    wait.lastLogged = start;
    await wait.log.write('system', `${reason}; trying again in ${minutes(REFUSAL_RETRY_MS)} minutes`);
  } else if (start - wait.lastLogged >= REFUSAL_LOG_EVERY_MS) {
    wait.lastLogged = start;
    await wait.log.write('system', `still failing after ${minutes(start - wait.since)} minutes: ${reason}`);
  }
  const pause = Math.min(REFUSAL_RETRY_MS, wait.msLeft?.() ?? REFUSAL_RETRY_MS);
  await wait.sleep(pause, wait.stop);
  wait.totalMs += wait.clock().getTime() - start;
  await wait.onWait?.(wait.totalMs, reason);
}

// Ends a refusal spell once the model answers and work goes on.
export async function endRefusal(wait: RefusalWait): Promise<void> {
  if (wait.since === undefined) return;
  const span = wait.clock().getTime() - wait.since;
  wait.since = undefined;
  await wait.log.write('system', `the model answers again after ${minutes(span)} minutes; work goes on`);
}
