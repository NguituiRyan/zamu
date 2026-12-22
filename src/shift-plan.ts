import { PlanStopped, planNight, type IssueGroup } from './crew/plan.ts';
import { testTickets } from './crew/tests-plan.ts';
import type { Ticket } from './ledger.ts';
import { isModelWait, isRefusal } from './refusal.ts';
import { isTestable } from './untested.ts';
import { waitForRefusal } from './shift-refusal.ts';
import { capReached, ended, stopping, type ShiftRun } from './shift-run.ts';
import type { SonarIssue } from './sonar.ts';

interface Plan {
  tickets: Ticket[];
  fallbacks: string[];
  // False when planning stopped before every batch was answered; the issues are then not marked seen.
  answered: boolean;
}

// Planning stops when the shift is stopping or over, or the spending cap is reached.
function halted(run: ShiftRun): boolean {
  return stopping(run) || ended(run) || capReached(run);
}

// Asks the scout about one batch. A refused call waits and is asked again, but only while planning may go on,
// so an answered batch is never asked again.
function askBatch(run: ShiftRun): (groups: readonly IssueGroup[]) => Promise<unknown> {
  return async (groups) => {
    for (;;) {
      if (halted(run)) throw new PlanStopped('planning stopped before the scout answered');
      try {
        return await run.deps.crew.scout(groups);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!isRefusal(message) && !isModelWait(error)) throw error;
        await waitForRefusal(run.refusal, message);
      }
    }
  };
}

async function plan(run: ShiftRun, issues: readonly SonarIssue[]): Promise<Plan> {
  const fallbacks: string[] = [];
  try {
    const tickets = await planNight({
      nightId: run.store.ledger().nightId,
      issues,
      config: run.config,
      ask: askBatch(run),
      onFallback: (reason) => fallbacks.push(reason),
      startAt: run.store.ledger().tickets.length + 1,
    });
    return { tickets, fallbacks, answered: true };
  } catch (error) {
    if (error instanceof PlanStopped) return { tickets: [], fallbacks, answered: false };
    throw error;
  }
}

// Tests tickets for the source files SonarQube reports as under-covered. A file that already has a
// tests ticket is skipped. Nothing is planned unless target.tests is configured.
async function testsFor(run: ShiftRun, startAt: number): Promise<Ticket[]> {
  const tests = run.config.target.tests;
  if (!tests) return [];
  const config = run.config;
  const known = new Set(run.store.ledger().tickets.filter((ticket) => ticket.kind === 'tests').map((ticket) => ticket.file));
  const untested = await run.deps.sonar.untested({
    match: (file: string) => isTestable(file, config, tests) && !known.has(file.replace(/\\/g, '/')),
    minUncovered: tests.minUncovered,
  });
  return testTickets(untested, config, tests, run.store.ledger().nightId, startAt);
}

// Plans new issues, records the tickets and the issue keys seen, and logs what the scout picked.
// A stopping or ended shift plans nothing; the tests tickets need no model, so they are still planned at the cap.
export async function planAndRecord(run: ShiftRun, issues: readonly SonarIssue[]): Promise<Ticket[]> {
  if (stopping(run) || ended(run)) return [];
  const planned = await plan(run, issues);
  if (stopping(run) || ended(run)) return [];
  const tests = await testsFor(run, run.store.ledger().tickets.length + planned.tickets.length + 1);
  const created = [...planned.tickets, ...tests];
  for (const reason of planned.fallbacks) await run.log.write('scout', `a batch went by debt: ${reason}`);
  for (const ticket of created) {
    const hint = ticket.hint ? `: ${ticket.hint}` : '';
    await run.log.write('scout', `planned ${ticket.id} ${ticket.rule} in ${ticket.file}${hint}`);
  }
  const keys = issues.map((issue) => issue.key);
  await run.store.update((draft) => {
    draft.tickets.push(...created);
    if (planned.answered) draft.seenKeys = [...new Set([...(draft.seenKeys ?? []), ...keys])];
  });
  return created;
}
