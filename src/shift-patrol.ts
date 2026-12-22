import { planAndRecord } from './shift-plan.ts';
import { ended, msLeft, stopping, type ShiftRun } from './shift-run.ts';

// With nothing left to work on, waits one patrol interval (or until the shift ends), then looks for
// issues not seen before and plans them. Returns false when the wait ended the shift or a stop came.
export async function patrol(run: ShiftRun): Promise<boolean> {
  const wait = Math.min(run.config.shift.patrolMinutes * 60_000, msLeft(run));
  await run.deps.sleep(wait);
  if (stopping(run) || ended(run)) return false;
  const open = await run.deps.sonar.openIssues();
  const seen = new Set(run.store.ledger().seenKeys ?? []);
  const fresh = open.filter((issue) => !seen.has(issue.key));
  const debtMinutes = open.reduce((sum, issue) => sum + issue.debtMinutes, 0);
  await run.store.update((draft) => {
    draft.latest = { issues: open.length, debtMinutes };
  });
  await run.log.write('system', `patrol: ${open.length} open issues${fresh.length > 0 ? `, ${fresh.length} new` : ''}`);
  if (fresh.length > 0) await planAndRecord(run, fresh);
  return true;
}
