import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Ledger, Ticket } from '../src/ledger.ts';
import { morningBody, morningTitle } from '../src/morning.ts';
import { buildFacts, plainOpening, type ShiftEvent } from '../src/report.ts';
import { renderHtml } from '../src/report-html.ts';
import { renderMarkdown } from '../src/report-text.ts';
import { testsEvidence } from '../src/crew/ticket-workflow.ts';

const REPO = 'owner/zamu';
const SONAR = 'https://sonarcloud.io/dashboard?id=owner_zamu';
const TESTS_FILE = 'src/x.ts';

function makeTicket(id: string, overrides: Partial<Ticket> = {}): Ticket {
  return {
    id,
    rule: 'typescript:S1116',
    file: 'src/a.ts',
    issues: [{ key: `AX-${id}`, line: 4, message: 'Remove this empty statement.' }],
    debtMinutes: 5,
    status: 'todo',
    attempt: 1,
    branch: `zamu/${id}`,
    costUsd: 0,
    tirionSessions: [],
    ...overrides,
  };
}

// One landed issue, one landed tests ticket and one parked ticket that Tirion found wrong.
function fixtureLedger(): Ledger {
  const lines = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  return {
    nightId: 'night-2026-12-22T15-00-00-000Z',
    startedAt: '2026-12-22T15:00:00.000Z',
    endsAt: '2026-12-22T22:00:00.000Z',
    finishedAt: '2026-12-22T22:00:00.000Z',
    restarts: [],
    costUsd: 1,
    baseline: { issues: 10, debtMinutes: 200, coverage: 40 },
    latest: { issues: 9, debtMinutes: 195, coverage: 55 },
    tickets: [
      makeTicket('T-001', {
        status: 'landed',
        costUsd: 0.5,
        outcome: 'checks passed, the gate is OK and the inspector approved',
        prUrl: 'https://github.com/owner/zamu/pull/1',
      }),
      makeTicket('T-101', {
        kind: 'tests',
        file: TESTS_FILE,
        rule: 'tests',
        status: 'landed',
        costUsd: 0.5,
        untested: { lines, toCover: 9, covered: 9 },
        outcome: 'checks passed, 9 of 9 untested lines are now tested',
        prUrl: 'https://github.com/owner/zamu/pull/2',
      }),
      makeTicket('T-102', {
        kind: 'tests',
        file: 'src/y.ts',
        rule: 'tests',
        status: 'parked',
        costUsd: 0.1,
        untested: { lines: [1, 2], toCover: 2, covered: 0 },
        outcome: 'the parser drops the last row of src/y.ts',
      }),
    ],
  };
}

function fixtureEvents(): ShiftEvent[] {
  return [
    {
      at: '2026-12-22T16:00:00.000Z',
      who: 'crew',
      text: 'T-102 | fix: Tirion found a problem in the code: the parser drops the last row of src/y.ts',
      ticket: 'T-102',
      attempt: 1,
      step: 'fix',
      status: 'finished',
    },
  ];
}

function factsOf(ledger: Ledger, events: ShiftEvent[]) {
  return buildFacts({ ledger, events, sonarUrl: SONAR, repo: REPO, nightBranch: 'night-shift' });
}

test('a landed tests ticket names its lines and the figures count them', () => {
  const facts = factsOf(fixtureLedger(), fixtureEvents());
  assert.equal(facts.linesNewlyTested, 9);
  assert.equal(facts.testFilesLanded, 1);
  assert.equal(facts.coverageBeforePct, 40);
  assert.equal(facts.coverageAfterPct, 55);
  const tested = facts.landed.find((row) => row.id === 'T-101');
  assert.equal(tested?.rule, `+9 lines tested in ${TESTS_FILE}`);
});

test('a FOUND park is listed first under Needs you, with its text', () => {
  const facts = factsOf(fixtureLedger(), fixtureEvents());
  assert.equal(facts.parked[0]?.id, 'T-102');
  assert.equal(facts.parked[0]?.found, true);
  assert.equal(facts.parked[0]?.reason, 'the parser drops the last row of src/y.ts');
});

test('the text report shows the tested lines, the FOUND park first and the coverage figures', () => {
  const facts = factsOf(fixtureLedger(), fixtureEvents());
  const text = renderMarkdown(facts, plainOpening(facts));
  assert.match(text, /\+9 lines tested in src\/x\.ts/);
  assert.match(text, /Lines newly tested/);
  assert.match(text, /40%, 55%/);
  const needs = text.indexOf('## Needs you');
  const found = text.indexOf('T-102', needs);
  const other = text.indexOf('T-001', needs);
  assert.ok(found > needs && (other === -1 || found < other));
});

test('the HTML top row shows lines newly tested when there are tests tickets', () => {
  const facts = factsOf(fixtureLedger(), fixtureEvents());
  const html = renderHtml(facts, plainOpening(facts));
  assert.match(html, /Lines newly tested/);
  assert.doesNotMatch(html, /Minutes of debt removed/);
});

test('the HTML top row keeps minutes of debt removed when there are no tests tickets', () => {
  const ledger = fixtureLedger();
  ledger.tickets = ledger.tickets.filter((ticket) => ticket.kind !== 'tests');
  const facts = factsOf(ledger, []);
  const html = renderHtml(facts, plainOpening(facts));
  assert.match(html, /Minutes of debt removed/);
});

test('the morning pull request counts fixes and test files and names the tested lines', () => {
  const ledger = fixtureLedger();
  assert.equal(morningTitle(ledger), 'Night shift 2026-12-22: 1 fixes, 1 test files');
  assert.match(morningBody(ledger), /\+9 lines tested in src\/x\.ts/);
});

test('the Inspector gets the kind, the untested lines and the source of a tests ticket', () => {
  const tests = fixtureLedger().tickets[1] as Ticket;
  const evidence = testsEvidence(tests, 'export const x = 1;');
  assert.match(evidence, /Kind: tests/);
  assert.match(evidence, /1, 2, 3, 4, 5, 6, 7, 8, 9/);
  assert.match(evidence, /export const x = 1;/);
});

test('the Inspector gets no tests evidence for an issue ticket', () => {
  assert.equal(testsEvidence(makeTicket('T-001'), 'export const x = 1;'), '');
});

test('the source given to the Inspector is cut at 20,000 characters', () => {
  const tests = fixtureLedger().tickets[1] as Ticket;
  const evidence = testsEvidence(tests, 'a'.repeat(30_000));
  assert.ok(evidence.includes('a'.repeat(20_000)));
  assert.ok(!evidence.includes('a'.repeat(20_001)));
});
