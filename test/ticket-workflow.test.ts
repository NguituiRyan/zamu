import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agent, createOmega } from '@future-agi/omega-core';
import {
  decide,
  readVerdict,
  runAttempt,
  type AttemptDeps,
  type AttemptOptions,
  type CoverageRun,
  type DecideInput,
} from '../src/crew/ticket-workflow.ts';
import type { Ticket } from '../src/ledger.ts';
import type { GateOutcome } from '../src/sonar.ts';
import type { FileChange } from '../src/workspace.ts';

const OK = { ok: true };
const PASSED: DecideInput = {
  fix: OK,
  check: { ok: true, sha: 'abc123' },
  submit: { ok: true, pr: 7 },
  gate: { status: 'OK', sha: 'abc123' },
  inspect: { verdict: 'approve', reason: 'looks right' },
};

const CASES: [string, Partial<DecideInput>, 'landed' | 'send_back' | 'parked', RegExp?][] = [
  ['every check passed', {}, 'landed'],
  ['the fix did not finish', { fix: { ok: false, reason: 'timeout' } }, 'send_back', /timeout/],
  ['the fix never ran', { fix: null }, 'send_back', /did not finish/],
  ['the checks failed', { check: { ok: false, reason: 'checks failed: lint' } }, 'send_back', /lint/],
  ['the checks never ran', { check: null }, 'send_back', /did not run/],
  ['the push was refused', { submit: { ok: false, reason: 'pull request is CLOSED' } }, 'send_back', /CLOSED/],
  ['the gate never ran', { gate: null }, 'parked', /no quality gate/],
  ['the gate timed out', { gate: { status: 'TIMEOUT', reason: 'no analysis' } }, 'parked', /no analysis/],
  ['the gate is ERROR and the inspector approves', { gate: { status: 'ERROR', reason: 'quality gate ERROR: coverage' } }, 'send_back', /coverage/],
  ['the gate is for another commit', { gate: { status: 'OK', sha: 'other' } }, 'parked', /another commit/],
  ['the gate status is unknown', { gate: { status: 'NONE', sha: 'abc123' } }, 'parked', /unexpected/],
  ['the inspector never answered', { inspect: null }, 'parked', /no inspector/],
  ['the inspector says send back', { inspect: { verdict: 'send_back', reason: 'drop the mock' } }, 'send_back', /drop the mock/],
  ['the inspector says park', { inspect: { verdict: 'park', reason: 'needs a person' } }, 'parked', /needs a person/],
];

for (const [name, change, outcome, reason] of CASES) {
  test(`decide: ${name} is ${outcome}`, () => {
    const result = decide({ ...PASSED, ...change });
    assert.equal(result.outcome, outcome);
    if (reason) assert.match(result.reason, reason);
  });
}

test('decide never lands an ERROR gate, even with an approving inspector', () => {
  const result = decide({ ...PASSED, gate: { status: 'ERROR', sha: 'abc123', reason: 'quality gate ERROR' } });
  assert.notEqual(result.outcome, 'landed');
});

test('readVerdict reads an approval and rejects anything else as a park', () => {
  assert.deepEqual(readVerdict('{"verdict":"approve","reason":"fine"}'), { verdict: 'approve', reason: 'fine' });
  assert.equal(readVerdict(null), null);
  assert.equal(readVerdict('not json')?.verdict, 'park');
  assert.equal(readVerdict('{"verdict":"yes","reason":"x"}')?.verdict, 'park');
  assert.equal(readVerdict('{"verdict":"approve"}')?.verdict, 'park');
});

const CHANGE: FileChange = { path: 'src/a.ts', added: 1, removed: 1, status: 'modified' };
const OK_GATE: GateOutcome = { status: 'OK', conditions: [], issues: [], url: 'https://example.test/sonar' };
const ERROR_GATE: GateOutcome = {
  status: 'ERROR',
  conditions: [{ metric: 'coverage', status: 'ERROR', actual: '10', threshold: '80' }],
  issues: [],
  url: 'https://example.test/sonar',
};

function ticket(): Ticket {
  return {
    id: 'T-001',
    rule: 'S1192',
    ruleName: 'Duplicated literals',
    file: 'src/a.ts',
    issues: [{ key: 'k1', line: 3, message: 'Define a constant' }],
    debtMinutes: 5,
    status: 'working',
    attempt: 1,
    branch: 'zamu/n1/t-001-s1192-src-a',
    costUsd: 0,
    tirionSessions: [],
  };
}

// A provider that answers the inspector with the given replies, then approves.
function scriptedProvider(answers: string[]) {
  const queue = [...answers];
  return {
    id: 'scripted',
    supports: ['text'] as const,
    generate: async () => ({
      content: queue.shift() ?? '{"verdict":"approve","reason":"looks right"}',
      usage: { inputTokens: 1, outputTokens: 1 },
    }),
  };
}

interface FakeOptions {
  answers?: string[];
  gate?: GateOutcome;
  changes?: FileChange[];
  pushFailures?: number;
  fixSummary?: string;
  coverage?: CoverageRun;
  runStorePath?: string;
}

function fakes(dir: string, options: FakeOptions): { deps: AttemptDeps; calls: { fix: number; push: number; pr: number; discard: number }; merges: [number, string][]; labels: string[]; comments: string[]; logs: string[] } {
  const calls = { fix: 0, push: 0, pr: 0, discard: 0 };
  const merges: [number, string][] = [];
  const labels: string[] = [];
  const comments: string[] = [];
  let pushFailures = options.pushFailures ?? 0;
  const inspector = agent({
    id: 'inspector',
    name: 'Inspector',
    instructions: 'Judge the change.',
    model: 'scripted',
    tools: [],
    memory: false,
  });
  const app = createOmega({ providers: [scriptedProvider(options.answers ?? [])], agents: [inspector] });
  const run = options.coverage;
  const deps: AttemptDeps = {
    workspace: {
      startBranch: async () => {},
      changes: async () => options.changes ?? [CHANGE],
      diff: async () => 'diff --git a/src/a.ts b/src/a.ts',
      snapshot: async () => 'snapshot',
      commit: async () => 'abc123',
      push: async () => {
        calls.push += 1;
        if (pushFailures > 0) {
          pushFailures -= 1;
          throw new Error('network was gone');
        }
      },
    },
    github: {
      morning: async () => undefined,
      ensurePullRequest: async () => {
        calls.pr += 1;
        return { number: 7, url: 'https://example.test/pr/7', state: 'OPEN' };
      },
      merge: async (number, sha) => {
        merges.push([number, sha]);
      },
      comment: async (_number, body) => {
        comments.push(body);
      },
      label: async (_number, name) => {
        labels.push(name);
      },
      find: async () => undefined,
    },
    sonar: { waitForGate: async () => options.gate ?? OK_GATE },
    fundi: {
      fix: async () => {
        calls.fix += 1;
        return { status: 'done', session: 's1', omegaSession: 'o1', costUsd: 0.25, summary: options.fixSummary ?? 'fixed' };
      },
    },
    runChecks: async () => ({ ok: true }),
    coverage: run ? async () => run : undefined,
    discard: async () => {
      calls.discard += 1;
    },
    limits: { maxFiles: 5, maxChangedLines: 200, handsOff: [] },
    runtime: app.runtime,
    inspector,
    runStorePath: options.runStorePath ?? join(dir, 'runs.json'),
    gate: { timeoutMs: 1000, pollMs: 1 },
    diffChars: 10_000,
  };
  return { deps, calls, merges, labels, comments, logs: [] };
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-ticket-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function optionsFor(dir: string, deps: AttemptDeps, onStep?: (line: string) => void): AttemptOptions {
  return { ticket: ticket(), attempt: 1, checkpointFile: join(dir, 'attempt-1.json'), deps, onStep };
}

test('a clean attempt lands once: fix, push, PR, gate, inspector, merge', () =>
  withDir(async (dir) => {
    const fake = fakes(dir, {});
    const result = await runAttempt(optionsFor(dir, fake.deps));
    assert.deepEqual(result, {
      outcome: 'landed',
      pr: 7,
      prUrl: 'https://example.test/pr/7',
      reason: 'checks passed, the gate is OK and the inspector approved',
    });
    assert.deepEqual(fake.merges, [[7, 'abc123']]);
    assert.equal(fake.calls.fix, 1);
    assert.equal(fake.calls.pr, 1);
    assert.ok(existsSync(join(dir, 'attempt-1.json')), 'the checkpoint is kept');
  }));

test('a run that loses the network fails, then resumes without fixing again or opening a second PR', () =>
  withDir(async (dir) => {
    const fake = fakes(dir, { pushFailures: 1 });
    const options = optionsFor(dir, fake.deps);
    await assert.rejects(runAttempt(options), /failed/);
    const result = await runAttempt(options);
    assert.equal(result.outcome, 'landed');
    assert.equal(fake.calls.fix, 1, 'fix runs exactly once');
    assert.equal(fake.calls.pr, 1, 'the pull request is opened once');
    assert.deepEqual(fake.merges, [[7, 'abc123']]);
  }));

test('a gate ERROR never merges, even when the inspector approves', () =>
  withDir(async (dir) => {
    const fake = fakes(dir, { gate: ERROR_GATE });
    const result = await runAttempt(optionsFor(dir, fake.deps));
    assert.equal(result.outcome, 'send_back');
    assert.match(result.reason, /coverage/);
    assert.deepEqual(fake.merges, []);
  }));

test('an inspector send_back sends the ticket back with its one instruction', () =>
  withDir(async (dir) => {
    const fake = fakes(dir, { answers: ['{"verdict":"send_back","reason":"remove the unrelated edit"}'] });
    const result = await runAttempt(optionsFor(dir, fake.deps));
    assert.deepEqual(result, {
      outcome: 'send_back',
      pr: 7,
      prUrl: 'https://example.test/pr/7',
      reason: 'remove the unrelated edit',
    });
    assert.deepEqual(fake.merges, []);
  }));

test('an inspector park labels and comments on the PR and merges nothing', () =>
  withDir(async (dir) => {
    const fake = fakes(dir, { answers: ['{"verdict":"park","reason":"needs a person"}'] });
    const result = await runAttempt(optionsFor(dir, fake.deps));
    assert.equal(result.outcome, 'parked');
    assert.deepEqual(fake.labels, ['needs-you']);
    assert.equal(fake.comments.length, 1);
    assert.deepEqual(fake.merges, []);
  }));

test('a scope refusal goes straight to land: nothing is pushed or opened', () =>
  withDir(async (dir) => {
    const fake = fakes(dir, { changes: [{ path: 'package.json', added: 1, removed: 0, status: 'modified' }] });
    const result = await runAttempt(optionsFor(dir, fake.deps));
    assert.equal(result.outcome, 'send_back');
    assert.match(result.reason, /^scope:/);
    assert.equal(fake.calls.push, 0);
    assert.equal(fake.calls.pr, 0);
  }));

test('the run is saved to the run store when it ends', () =>
  withDir(async (dir) => {
    const fake = fakes(dir, {});
    await runAttempt(optionsFor(dir, fake.deps));
    assert.ok(existsSync(join(dir, 'runs.json')));
  }));

test('a failed run-store save is logged and the attempt still lands', () =>
  withDir(async (dir) => {
    await writeFile(join(dir, 'blocked'), 'a file, not a folder');
    const fake = fakes(dir, { runStorePath: join(dir, 'blocked', 'runs.json') });
    const lines: string[] = [];
    const result = await runAttempt(optionsFor(dir, fake.deps, (line) => lines.push(line)));
    assert.equal(result.outcome, 'landed');
    assert.ok(lines.some((line) => line.includes('run store save failed')));
  }));

const TESTS_CHANGE: FileChange = { path: 'test/src-a.test.ts', added: 9, removed: 0, status: 'modified' };

function testsTicket(): Ticket {
  return { ...ticket(), id: 'T-002', rule: 'untested', ruleName: 'Missing tests', kind: 'tests', testFile: 'test/src-a.test.ts', untested: { lines: [2, 3, 7], toCover: 40 } };
}

test('a tests ticket lands when the coverage run shows enough of its untested lines as run', () =>
  withDir(async (dir) => {
    const lcov = 'SF:src/a.ts\nDA:2,1\nDA:3,1\nDA:7,1\nend_of_record';
    const fake = fakes(dir, { changes: [TESTS_CHANGE], coverage: { ok: true, lcov } });
    const result = await runAttempt({ ...optionsFor(dir, fake.deps), ticket: testsTicket() });
    assert.equal(result.outcome, 'landed');
    assert.equal(result.covered, 3);
  }));

test('a tests ticket is sent back when too few of its untested lines run', () =>
  withDir(async (dir) => {
    const lcov = 'SF:src/a.ts\nDA:2,1\nDA:3,0\nDA:7,0\nend_of_record';
    const fake = fakes(dir, { changes: [TESTS_CHANGE], coverage: { ok: true, lcov } });
    const result = await runAttempt({ ...optionsFor(dir, fake.deps), ticket: testsTicket() });
    assert.equal(result.outcome, 'send_back');
    assert.match(result.reason, /^coverage: 1 of 3 untested lines are now run/);
    assert.deepEqual(fake.merges, []);
  }));

test('a tests ticket whose coverage run fails is sent back with the reason', () =>
  withDir(async (dir) => {
    const fake = fakes(dir, { changes: [TESTS_CHANGE], coverage: { ok: false, reason: 'coverage/lcov.info was not written' } });
    const result = await runAttempt({ ...optionsFor(dir, fake.deps), ticket: testsTicket() });
    assert.equal(result.outcome, 'send_back');
    assert.match(result.reason, /was not written/);
  }));

test('FOUND from Tirion parks the ticket at once, drops the working copy and never pushes', () =>
  withDir(async (dir) => {
    const fake = fakes(dir, { changes: [TESTS_CHANGE], fixSummary: 'FOUND: the parser drops the last row of src/a.ts' });
    const result = await runAttempt({ ...optionsFor(dir, fake.deps), ticket: testsTicket() });
    assert.equal(result.outcome, 'parked');
    assert.equal(result.reason, 'the parser drops the last row of src/a.ts');
    assert.equal(fake.calls.fix, 1);
    assert.equal(fake.calls.push, 0);
    assert.equal(fake.calls.discard, 1);
  }));
