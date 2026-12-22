import { planNight } from './crew/plan.ts';
import { testTickets } from './crew/tests-plan.ts';
import type { Ticket } from './ledger.ts';
import { isModelWait, isRefusal } from './refusal.ts';
import { isTestable } from './untested.ts';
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
export async function planAndRecord(run: ShiftRun, issues: readonly SonarIssue[]): Promise<Ticket[]> {
  const planned = await plan(run, issues);
  if (planned === undefined) return [];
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
    draft.seenKeys = [...new Set([...(draft.seenKeys ?? []), ...keys])];
  });
  return created;
}
