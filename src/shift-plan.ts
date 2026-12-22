import { planNight } from './crew/plan.ts';
import type { Ticket } from './ledger.ts';
import { isModelWait, isRefusal } from './refusal.ts';
import { waitForRefusal } from './shift-refusal.ts';
import { stopping, type ShiftRun } from './shift-run.ts';
import type { SonarIssue } from './sonar.ts';

interface Plan {
  tickets: Ticket[];
  fallbacks: string[];
}

// Plans the given issues. A refused scout call waits and asks again; the batches that fell back
// are reported once the plan is complete.
async function plan(run: ShiftRun, issues: readonly SonarIssue[]): Promise<Plan | undefined> {
  for (;;) {
    const fallbacks: string[] = [];
    try {
      const tickets = await planNight({
        nightId: run.store.ledger().nightId,
        issues,
        config: run.config,
        ask: (groups) => run.deps.crew.scout(groups),
        onFallback: (reason) => fallbacks.push(reason),
        startAt: run.store.ledger().tickets.length + 1,
      });
      return { tickets, fallbacks };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!isRefusal(message) && !isModelWait(error)) throw error;
      if (stopping(run)) return undefined;
      await waitForRefusal(run.refusal, message);
    }
  }
}

// Plans new issues, records the tickets and the issue keys seen, and logs what the scout picked.
export async function planAndRecord(run: ShiftRun, issues: readonly SonarIssue[]): Promise<Ticket[]> {
  const planned = await plan(run, issues);
  if (planned === undefined) return [];
  for (const reason of planned.fallbacks) await run.log.write('scout', `a batch went by debt: ${reason}`);
  for (const ticket of planned.tickets) {
    const hint = ticket.hint ? `: ${ticket.hint}` : '';
    await run.log.write('scout', `planned ${ticket.id} ${ticket.rule} in ${ticket.file}${hint}`);
  }
  const keys = issues.map((issue) => issue.key);
  await run.store.update((draft) => {
    draft.tickets.push(...planned.tickets);
    draft.seenKeys = [...new Set([...(draft.seenKeys ?? []), ...keys])];
  });
  return planned.tickets;
}
