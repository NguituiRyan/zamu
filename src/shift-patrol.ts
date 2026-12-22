import { planAndRecord } from './shift-plan.ts';
import { ended, msLeft, stopping, type ShiftRun } from './shift-run.ts';

export interface PatrolOptions {
  // False when the spending cap is reached: the patrol reads SonarQube but plans nothing, since planning calls the model.
  plan?: boolean;
}

// With nothing left to work on, waits one patrol interval (or until the shift ends or a stop comes), then reads
// SonarQube and plans the issues not seen before. A failure is logged in one line and the patrol goes on.
// Returns false when the wait ended the shift or a stop came.
export async function patrol(run: ShiftRun, options: PatrolOptions = {}): Promise<boolean> {
  const wait = Math.min(run.config.shift.patrolMinutes * 60_000, msLeft(run));
  await run.deps.sleep(wait, run.control.signal);
  if (stopping(run) || ended(run)) return false;
  try {
    await look(run, options.plan ?? true);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await run.log.write('system', `patrol failed; trying again in ${run.config.shift.patrolMinutes} minutes: ${reason}`);
  }
  return true;
}

async function look(run: ShiftRun, plan: boolean): Promise<void> {
  const open = await run.deps.sonar.openIssues();
  const seen = new Set(run.store.ledger().seenKeys ?? []);
  const fresh = open.filter((issue) => !seen.has(issue.key));
  const debtMinutes = open.reduce((sum, issue) => sum + issue.debtMinutes, 0);
  await run.store.update((draft) => {
    draft.latest = { issues: open.length, debtMinutes };
  });
  await run.log.write('system', `patrol: ${open.length} open issues${fresh.length > 0 ? `, ${fresh.length} new` : ''}`);
  if (plan && fresh.length > 0) await planAndRecord(run, fresh);
}
