import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ledger, Ticket } from '../src/ledger.ts';
import {
  buildFacts,
  clerkOpening,
  plainOpening,
  repeatedSteps,
  writeReport,
  type Facts,
  type ShiftEvent,
} from '../src/report.ts';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-report-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const REPO = 'owner/zamu';
const SONAR = 'https://sonarcloud.io/dashboard?id=owner_zamu';

function prUrl(number: number): string {
  return `https://github.com/owner/zamu/pull/${number}`;
}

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

function fixtureLedger(): Ledger {
  return {
    nightId: 'night-2026-12-22T15-00-00-000Z',
    startedAt: '2026-12-22T15:00:00.000Z',
    endsAt: '2026-12-22T22:00:00.000Z',
    finishedAt: '2026-12-22T22:00:00.000Z',
    restarts: [{ at: '2026-12-22T17:00:00.000Z', ticket: 'T-002', step: 'submit' }],
    costUsd: 1.25,
    baseline: { issues: 10, debtMinutes: 200 },
    latest: { issues: 7, debtMinutes: 150 },
    tickets: [
      makeTicket('T-001', {
        status: 'landed',
        attempt: 1,
        costUsd: 0.5,
        prUrl: prUrl(1),
        outcome: 'checks passed, the gate is OK and the inspector approved',
        startedAt: '2026-12-22T15:05:00.000Z',
        finishedAt: '2026-12-22T15:40:00.000Z',
      }),
      makeTicket('T-002', {
        status: 'landed',
        attempt: 2,
        costUsd: 0.5,
        prUrl: prUrl(2),
        outcome: 'checks passed, the gate is OK and the inspector approved',
        startedAt: '2026-12-22T16:00:00.000Z',
        finishedAt: '2026-12-22T18:00:00.000Z',
      }),
      makeTicket('T-003', {
        status: 'parked',
        attempt: 2,
        costUsd: 0.25,
        prUrl: prUrl(3),
        outcome: 'after 2 attempts: quality gate ERROR: new_bugs',
        startedAt: '2026-12-22T19:00:00.000Z',
        finishedAt: '2026-12-22T21:00:00.000Z',
      }),
      makeTicket('T-004', { status: 'skipped' }),
    ],
  };
}

function step(at: string, ticket: string, attempt: number, name: string): ShiftEvent {
  return { at, who: 'crew', text: `${ticket} | ${name} finished`, ticket, attempt, step: name, status: 'finished' };
}

function fixtureEvents(): ShiftEvent[] {
  return [
    step('2026-12-22T15:06:00.000Z', 'T-001', 1, 'prepare'),
    step('2026-12-22T15:20:00.000Z', 'T-001', 1, 'fix'),
    step('2026-12-22T16:00:00.000Z', 'T-002', 1, 'prepare'),
    { at: '2026-12-22T16:30:00.000Z', who: 'crew', text: 'T-002 sent back, attempt 2 starts: checks failed: npm test exits 1' },
    { at: '2026-12-22T17:05:00.000Z', who: 'crew', text: 'T-002 | prepare finished', ticket: 'T-002', attempt: 2, step: 'prepare', status: 'finished' },
    step('2026-12-22T17:10:00.000Z', 'T-002', 2, 'fix'),
    { at: '2026-12-22T17:30:00.000Z', who: 'system', text: 'the model refused a request: rate limited; trying again in 5 minutes' },
    { at: '2026-12-22T18:00:00.000Z', who: 'crew', text: 'T-002 landed: checks passed, the gate is OK and the inspector approved' },
    { at: '2026-12-22T21:00:00.000Z', who: 'crew', text: 'T-003 parked: after 2 attempts: quality gate ERROR: new_bugs' },
    { at: '2026-12-22T22:00:00.000Z', who: 'system', text: 'shift over: the shift time ran out' },
  ];
}

function fixtureFacts(): Facts {
  return buildFacts({ ledger: fixtureLedger(), events: fixtureEvents(), sonarUrl: SONAR, repo: REPO, nightBranch: 'night-shift' });
}

async function failingClerk(): Promise<never> {
  throw new Error('model unavailable');
}

test('buildFacts computes every figure from the ledger and the events', () => {
  const facts = fixtureFacts();
  assert.equal(facts.hoursOnShift, 7);
  assert.equal(facts.longestStretchMinutes, 300);
  assert.equal(facts.ticketsLanded, 2);
  assert.equal(facts.ticketsParked, 1);
  assert.equal(facts.ticketsSkipped, 1);
  assert.equal(facts.firstAttemptRate, 33);
  assert.equal(facts.debtRemovedMinutes, 50);
  assert.equal(facts.issuesBefore, 10);
  assert.equal(facts.issuesAfter, 7);
  assert.equal(facts.costUsd, 1.25);
  assert.deepEqual(facts.restarts, [{ at: '2026-12-22T17:00:00.000Z', ticket: 'T-002', step: 'submit', stepNumber: 4 }]);
  assert.equal(facts.repeatedSteps, 0);
  assert.equal(facts.sentBack[0]?.kind, 'failed check');
  assert.equal(facts.landed[0]?.sonar, 'OK');
  assert.equal(facts.waits.length, 1);
});

test('repeatedSteps counts a finished step seen twice for one ticket and attempt', () => {
  const events = [
    step('2026-12-22T15:00:00.000Z', 'T-001', 1, 'fix'),
    step('2026-12-22T15:01:00.000Z', 'T-001', 1, 'fix'),
    step('2026-12-22T15:02:00.000Z', 'T-001', 2, 'fix'),
  ];
  assert.equal(repeatedSteps(events), 1);
});

test('writeReport writes the markdown and a self-contained HTML book', async () => {
  await withTempDir(async (dir) => {
    await writeReport({ facts: fixtureFacts(), clerk: failingClerk, dir });
    const md = await readFile(join(dir, 'morning-report.md'), 'utf8');
    const html = await readFile(join(dir, 'morning-report.html'), 'utf8');
    for (const heading of ['## Needs you', '## What changed', '## What went wrong', '## The numbers', '## Occurrence Book']) {
      assert.ok(md.includes(heading), heading);
    }
    assert.match(md, /\[open the pull request\]\(https:\/\/github\.com\/owner\/zamu\/pull\/3\)/);
    assert.match(html, /OCCURRENCE BOOK/);
    assert.ok(html.includes('$1.25'));
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /<link|<img|@import|url\(\s*['"]?https?:/i);
    assert.match(html, /<a href="https:\/\/rytrix\.co\.ke" target="_blank" rel="noopener">Rytrix<\/a>/);
  });
});

test('a report with no failures says so', async () => {
  await withTempDir(async (dir) => {
    const ledger: Ledger = {
      ...fixtureLedger(),
      restarts: [],
      tickets: [makeTicket('T-001', { status: 'landed', attempt: 1, prUrl: prUrl(1), outcome: 'checks passed' })],
    };
    const facts = buildFacts({ ledger, events: [], sonarUrl: SONAR, repo: REPO, nightBranch: 'night-shift' });
    await writeReport({ facts, clerk: failingClerk, dir });
    const md = await readFile(join(dir, 'morning-report.md'), 'utf8');
    const html = await readFile(join(dir, 'morning-report.html'), 'utf8');
    assert.match(md, /Nothing went wrong: no send-backs, failed checks, failed gates, restarts or waits\./);
    assert.match(html, /Nothing went wrong: no send-backs/);
  });
});

test('a hostile issue message is escaped in both files', async () => {
  await withTempDir(async (dir) => {
    const hostile = '<img src=x onerror=alert(1)> [click](javascript:alert(1)) | *bold*';
    const ledger: Ledger = {
      ...fixtureLedger(),
      tickets: [makeTicket('T-009', { status: 'parked', prUrl: prUrl(9), issues: [{ key: 'AX-9', message: hostile }], outcome: 'checks failed' })],
    };
    const facts = buildFacts({ ledger, events: [], sonarUrl: SONAR, repo: REPO, nightBranch: 'night-shift' });
    await writeReport({ facts, clerk: failingClerk, dir });
    const md = await readFile(join(dir, 'morning-report.md'), 'utf8');
    const html = await readFile(join(dir, 'morning-report.html'), 'utf8');
    assert.doesNotMatch(html, /<img/);
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.doesNotMatch(html, /href="javascript:/i);
    assert.doesNotMatch(md, /(?<!\\)<img/);
    assert.ok(md.includes('\\<img'));
  });
});

const PROVIDER_LINE = 'Model provider anthropic failed: 429 {"type":"error","error":{"type":"rate_limit_error"}}; trying again in 5 minutes';

test('a provider wait line is a wait, shown without its JSON in the report and the book', async () => {
  await withTempDir(async (dir) => {
    const events: ShiftEvent[] = [
      { at: '2026-12-22T19:26:00.000Z', who: 'system', text: PROVIDER_LINE },
      { at: '2026-12-22T19:31:00.000Z', who: 'system', text: 'the model answers again after 5 minutes; work goes on' },
    ];
    const ledger: Ledger = { ...fixtureLedger(), restarts: [] };
    const facts = buildFacts({ ledger, events, sonarUrl: SONAR, repo: REPO, nightBranch: 'night-shift' });
    const shown = 'Model provider anthropic failed: 429; trying again in 5 minutes';
    assert.deepEqual(facts.waits, [shown, 'the model answers again after 5 minutes; work goes on']);
    assert.ok(facts.book.some((line) => line.text === shown));
    await writeReport({ facts, clerk: failingClerk, dir });
    const md = await readFile(join(dir, 'morning-report.md'), 'utf8');
    const html = await readFile(join(dir, 'morning-report.html'), 'utf8');
    assert.ok(md.includes(`Waited: ${shown}.`));
    assert.ok(html.includes(`Waited: ${shown}.`));
    assert.doesNotMatch(md, /rate_limit_error|\{"type"/);
    assert.doesNotMatch(html, /rate_limit_error|\{"type"/);
  });
});

test('a still-failing line is a wait too', () => {
  const events: ShiftEvent[] = [
    { at: '2026-12-22T20:00:00.000Z', who: 'system', text: 'still failing after 30 minutes: Model provider anthropic failed: 429 {"type":"error"}' },
  ];
  const facts = buildFacts({ ledger: { ...fixtureLedger(), restarts: [] }, events, sonarUrl: SONAR, repo: REPO, nightBranch: 'night-shift' });
  assert.deepEqual(facts.waits, ['still failing after 30 minutes: Model provider anthropic failed: 429']);
});

test('a shift that ends while the model still refuses says so, with the minutes from the ledger', async () => {
  await withTempDir(async (dir) => {
    const events: ShiftEvent[] = [{ at: '2026-12-22T19:26:00.000Z', who: 'system', text: PROVIDER_LINE }];
    const ledger: Ledger = { ...fixtureLedger(), restarts: [], refusals: { minutes: 38, reason: 'Model provider anthropic failed: 429' } };
    const facts = buildFacts({ ledger, events, sonarUrl: SONAR, repo: REPO, nightBranch: 'night-shift' });
    const sentence = 'The model was still refusing calls when the shift ended, after 38 minutes of waiting.';
    await writeReport({ facts, clerk: failingClerk, dir });
    const md = await readFile(join(dir, 'morning-report.md'), 'utf8');
    const html = await readFile(join(dir, 'morning-report.html'), 'utf8');
    assert.ok(md.includes(sentence));
    assert.ok(html.includes(sentence));
  });
});

test('a model that answers again before the end is not reported as still refusing', () => {
  const events: ShiftEvent[] = [
    { at: '2026-12-22T19:26:00.000Z', who: 'system', text: PROVIDER_LINE },
    { at: '2026-12-22T19:31:00.000Z', who: 'system', text: 'the model answers again after 5 minutes; work goes on' },
  ];
  const ledger: Ledger = { ...fixtureLedger(), restarts: [], refusals: { minutes: 5, reason: 'x' } };
  const facts = buildFacts({ ledger, events, sonarUrl: SONAR, repo: REPO, nightBranch: 'night-shift' });
  assert.equal(facts.stillRefusedMinutes, undefined);
});

test('a failed patrol is a wait, not a refusing model', async () => {
  await withTempDir(async (dir) => {
    const line = 'patrol failed; trying again in 10 minutes: fetch failed';
    const events: ShiftEvent[] = [{ at: '2026-12-22T19:26:00.000Z', who: 'system', text: line }];
    const facts = buildFacts({ ledger: { ...fixtureLedger(), restarts: [] }, events, sonarUrl: SONAR, repo: REPO, nightBranch: 'night-shift' });
    assert.equal(facts.stillRefusedMinutes, undefined);
    assert.deepEqual(facts.waits, [line]);
    await writeReport({ facts, clerk: failingClerk, dir });
    const md = await readFile(join(dir, 'morning-report.md'), 'utf8');
    assert.ok(md.includes(`Waited: ${line}.`));
    assert.doesNotMatch(md, /still refusing/);
  });
});

test('the clerk opening is used only when every number in it is in the facts', async () => {
  const facts = fixtureFacts();
  const plain = plainOpening(facts);
  const good = { headline: '2 tickets landed', opening: 'The night ran 7 hours.' };
  assert.deepEqual(await clerkOpening(facts, async () => good), good);
  assert.deepEqual(await clerkOpening(facts, async () => ({ headline: 'Busy', opening: 'There were 99 tickets.' })), plain);
  assert.deepEqual(await clerkOpening(facts, failingClerk), plain);
});
