import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ZamuConfig } from '../src/config.ts';
import { testTickets } from '../src/crew/tests-plan.ts';

const config = {
  limits: { handsOff: ['src/legacy/**'] },
  target: { tests: { dir: 'test', include: ['src/**/*.ts'], exclude: ['src/gen/**'], minUncovered: 8, maxLines: 250, coverage: [] } },
} as unknown as ZamuConfig;

const tests = config.target.tests!;

test('testTickets builds one tests ticket per file, most uncovered first', () => {
  const tickets = testTickets(
    [
      { file: 'src/a.ts', uncovered: 10, toCover: 40, lines: [2, 3] },
      { file: 'src/b.ts', uncovered: 20, toCover: 50, lines: [7] },
    ],
    config,
    tests,
    'night-1',
    5,
  );
  assert.deepEqual(
    tickets.map((ticket) => [ticket.id, ticket.file, ticket.testFile, ticket.kind]),
    [
      ['T-005', 'src/b.ts', 'test/src-b.test.ts', 'tests'],
      ['T-006', 'src/a.ts', 'test/src-a.test.ts', 'tests'],
    ],
  );
  assert.equal(tickets[1]?.hint, 'Write tests in test/src-a.test.ts that cover the uncovered lines 2-3 of src/a.ts.');
  assert.equal(tickets[1]?.ruleName, 'Missing tests');
  assert.equal(tickets[1]?.debtMinutes, 1);
  assert.deepEqual(tickets[1]?.untested, { lines: [2, 3], toCover: 40 });
});
