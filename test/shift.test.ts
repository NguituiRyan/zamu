import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCrew, type CrewOptions } from '../src/crew/agents.ts';
import type { ZamuConfig } from '../src/config.ts';
import type { PullRequest } from '../src/github.ts';
import { openLedger, type Ledger } from '../src/ledger.ts';
import type { SonarIssue } from '../src/sonar.ts';
import { acquireLock, releaseLock } from '../src/shift-lock.ts';
import { runShift, type ShiftDeps } from '../src/shift.ts';
import type { FixInput, FundiResult } from '../src/tirion.ts';
import type { FileChange } from '../src/workspace.ts';

const CONFIG: ZamuConfig = {
  target: { repo: 'owner/zamu', nightBranch: 'zamu/nights', workspace: 'workspace', install: [], checks: [] },
  sonar: { host: 'https://sonar.test', organization: 'org', projectKey: 'proj' },
  shift: { hours: 2, maxUsd: 5, patrolMinutes: 10, maxAttempts: 2 },
  limits: { maxFiles: 5, maxChangedLines: 200, handsOff: [] },
  tirion: { command: 'tirion', model: 'claude-haiku-5-5', providerProfile: 'anthropic', timeoutSeconds: 900 },
  agents: { model: 'claude-haiku-5-5' },
};

const CHANGE: FileChange = { path: 'src/a.ts', added: 1, removed: 1, status: 'modified' };
const OK_GATE = { status: 'OK' as const, conditions: [], issues: [], url: 'https://example.test/sonar' };
const APPROVE = '{"verdict":"approve","reason":"looks right"}';
const SEND_BACK = '{"verdict":"send_back","reason":"drop the mock"}';
const START = Date.parse('2027-01-01T20:00:00Z');

interface HarnessOptions {
  issues: SonarIssue[];
  laterIssues?: SonarIssue[];
  answers?: string[];
  hours?: number;
  maxUsd?: number;
  cost?: number;
  // The fix result for the nth call of Tirion.
  fix?: (call: number) => FundiResult;
}

interface State {
  now: number;
  fixes: FixInput[];
  opens: number;
  openCalls: number;
  commits: number;
  merges: number;
  labels: string[];
  comments: string[];
  prs: Map<string, PullRequest>;
  lines: string[];
  reports: string[];
  onOpen?: () => void;
}

// A provider that answers the inspector in order, then approves.
function scripted(answers: string[]): CrewOptions['provider'] {
  const queue = [...answers];
  return {
    id: 'scripted',
    supports: ['text'],
    generate: async () => ({ content: queue.shift() ?? APPROVE, usage: { inputTokens: 1, outputTokens: 1 } }),
  } as unknown as CrewOptions['provider'];
}

function issue(key: string, rule: string): SonarIssue {
  return { key, rule, file: 'src/a.ts', line: 3, message: 'Fix it', severity: 'MINOR', type: 'CODE_SMELL', debtMinutes: 5 };
}

function harness(dir: string, options: HarnessOptions) {
  const runsDir = join(dir, 'runs');
  const lockPath = join(dir, 'shift.lock');
  const stop = new AbortController();
  const crew = createCrew({
    config: { ...CONFIG, shift: { ...CONFIG.shift, hours: options.hours ?? CONFIG.shift.hours } },
    provider: scripted(options.answers ?? []),
  });
  const state: State = {
    now: START,
    fixes: [],
    opens: 0,
    openCalls: 0,
    commits: 0,
    merges: 0,
    labels: [],
    comments: [],
    prs: new Map(),
    lines: [],
    reports: [],
  };
  const fix = options.fix ?? (() => ({ status: 'done', session: 's', omegaSession: 'o', costUsd: options.cost ?? 0.25, summary: 'fixed' }));
  const deps: ShiftDeps = {
    clock: () => new Date(state.now),
    sleep: async (ms) => {
      state.now += ms;
    },
    pid: 4242,
    isAlive: () => false,
    lockPath,
    runsDir,
    crew: {
      ...crew,
      // The scout picks every group it is given, so the test does not depend on its answer.
      scout: async (groups) => ({ picks: groups.map((group) => ({ n: group.n, risk: 'low' as const, hint: 'extract a constant' })) }),
    },
    sonar: {
      openIssues: async () => {
        state.openCalls += 1;
        return state.openCalls >= 2 && options.laterIssues ? [...options.issues, ...options.laterIssues] : [...options.issues];
      },
      totals: async () => ({ issues: options.issues.length, debtMinutes: 0, lines: 0, coverage: 0 }),
      untested: async () => [],
    },
    attempt: {
      workspace: {
        startBranch: async () => {},
        changes: async () => [CHANGE],
        diff: async () => 'diff --git a/src/a.ts b/src/a.ts',
        snapshot: async () => 'snapshot',
        commit: async () => {
          state.commits += 1;
          return `sha${state.commits}`;
        },
        push: async () => {},
      },
      github: {
        morning: async () => undefined,
        ensurePullRequest: async (input) => {
          const existing = state.prs.get(input.branch);
          if (existing) return existing;
          const pr: PullRequest = { number: state.prs.size + 1, url: `https://example.test/pr/${state.prs.size + 1}`, state: 'OPEN' };
          state.prs.set(input.branch, pr);
          state.opens += 1;
          const hook = state.onOpen;
          state.onOpen = undefined;
          hook?.();
          return pr;
        },
        merge: async () => {
          state.merges += 1;
        },
        comment: async (_number, body) => {
          state.comments.push(body);
        },
        label: async (_number, name) => {
          state.labels.push(name);
        },
        find: async (branch) => state.prs.get(branch),
      },
      sonar: { waitForGate: async () => OK_GATE },
      fundi: {
        fix: async (input) => {
          state.fixes.push(input);
          return fix(state.fixes.length);
        },
      },
      runChecks: async () => ({ ok: true }),
      limits: CONFIG.limits,
      runtime: crew.runtime,
      inspector: crew.inspector,
      runStorePath: join(dir, 'runs.json'),
      gate: { timeoutMs: 1000, pollMs: 1 },
      diffChars: 10_000,
    },
    report: async (_dir, ledger: Ledger) => {
      state.reports.push(ledger.nightId);
    },
    echo: (line) => state.lines.push(line),
    stop: stop.signal,
  };
  return { deps, state, stop, runsDir, lockPath };
}

async function nightLedger(runsDir: string): Promise<Ledger> {
  const names = await readdir(runsDir);
  const store = await openLedger(join(runsDir, names[0] ?? ''));
  assert.ok(store, 'a night was written');
  return store.ledger();
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-shift-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('a night lands its tickets, patrols until the shift ends, and writes the report', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192'), issue('k2', 'S1116')] });
    const result = await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(result.finished, true);
    assert.deepEqual(ledger.tickets.map((ticket) => ticket.status), ['landed', 'landed']);
    assert.equal(h.state.fixes.length, 2);
    assert.equal(h.state.reports.length, 1);
    assert.ok(h.state.lines.some((line) => line.includes('patrol:')));
    assert.equal(existsSync(h.lockPath), false, 'the lock is released');
  });
});

test('a crash during submit resumes from the saved checkpoint and opens the pull request once', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')] });
    h.state.onOpen = () => {
      h.stop.abort();
      throw new Error('the process was killed');
    };
    const first = await runShift({ config: CONFIG, deps: h.deps });
    assert.equal(first.finished, false);
    assert.equal((await nightLedger(h.runsDir)).tickets[0]?.status, 'working');

    h.deps.stop = new AbortController().signal;
    const second = await runShift({ config: CONFIG, deps: h.deps });
    assert.equal(second.finished, true);
    assert.equal(h.state.fixes.length, 1, 'the fix ran once');
    assert.equal(h.state.opens, 1, 'the pull request was opened once');
    assert.ok(h.state.lines.some((line) => line.includes('picked up T-001 from step 4 of 7 (submit)')));
    assert.equal((await nightLedger(h.runsDir)).tickets[0]?.status, 'landed');
  });
});

test('a send back starts attempt 2 with the inspector reason as feedback', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')], answers: [SEND_BACK] });
    await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(ledger.tickets[0]?.status, 'landed');
    assert.equal(ledger.tickets[0]?.attempt, 2);
    assert.equal(h.state.fixes.length, 2);
    assert.match(String(h.state.fixes[1]?.feedback), /drop the mock/);
  });
});

test('a ticket parks after two failed attempts and the pull request is labelled', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')], answers: [SEND_BACK, SEND_BACK] });
    await runShift({ config: CONFIG, deps: h.deps });
    const ticket = (await nightLedger(h.runsDir)).tickets[0];
    assert.equal(ticket?.status, 'parked');
    assert.equal(h.state.fixes.length, 2);
    assert.ok(h.state.labels.includes('needs-you'));
    assert.ok(h.state.comments.some((body) => body.startsWith('Parked: after 2 attempts')));
  });
});

test('the spend cap stops new tickets once reached', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192'), issue('k2', 'S1116')], maxUsd: 2, cost: 3 });
    const result = await runShift({ config: { ...CONFIG, shift: { ...CONFIG.shift, maxUsd: 2 } }, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(result.finished, true);
    assert.deepEqual(ledger.tickets.map((ticket) => ticket.status), ['landed', 'todo']);
    assert.equal(h.state.fixes.length, 1);
    assert.ok(h.state.lines.some((line) => line.includes('spending cap')));
  });
});

test('a refusal waits and the work goes on once the model answers', async () => {
  await withDir(async (dir) => {
    const refused: FundiResult = { status: 'refused', session: 'r', omegaSession: 'r', costUsd: 0, summary: 'provider request failed: spending limit reached' };
    const h = harness(dir, { issues: [issue('k1', 'S1192')], fix: (call) => (call === 1 ? refused : { status: 'done', session: 's', omegaSession: 'o', costUsd: 0.25, summary: 'fixed' }) });
    await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(ledger.tickets[0]?.status, 'landed');
    assert.equal(ledger.tickets[0]?.attempt, 1, 'a refusal uses no attempt');
    assert.equal(h.state.fixes.length, 2);
    assert.equal(ledger.refusals?.minutes, 5);
    assert.ok(h.state.lines.some((line) => line.includes('trying again in 5 minutes')));
    assert.ok(h.state.lines.some((line) => line.includes('answers again after 5 minutes')));
  });
});

test('a refusal that lasts to the end of the shift leaves the ticket working for the next night', async () => {
  await withDir(async (dir) => {
    const refused: FundiResult = { status: 'refused', session: 'r', omegaSession: 'r', costUsd: 0, summary: 'provider request failed: spending limit reached' };
    const h = harness(dir, { issues: [issue('k1', 'S1192')], hours: 1, fix: () => refused });
    const result = await runShift({ config: { ...CONFIG, shift: { ...CONFIG.shift, hours: 1 } }, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(result.finished, true);
    assert.equal(ledger.tickets[0]?.status, 'working');
    assert.ok(h.state.lines.some((line) => line.includes('still failing after 30 minutes')));
  });
});

test('patrol plans an issue that appears after the night began', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')], laterIssues: [issue('k2', 'S1116')] });
    await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.deepEqual(ledger.tickets.map((ticket) => ticket.status), ['landed', 'landed']);
    assert.ok(h.state.lines.some((line) => line.includes('patrol: 2 open issues, 1 new')));
  });
});

test('a lock held by a live process stops the shift; one held by a dead process is taken over', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')] });
    await acquireLock(h.lockPath, { pid: 999, startedAt: '2027-01-01T19:00:00Z', isAlive: () => true });
    await assert.rejects(runShift({ config: CONFIG, deps: { ...h.deps, isAlive: () => true } }));
    assert.equal(h.state.fixes.length, 0);

    const result = await runShift({ config: CONFIG, deps: { ...h.deps, isAlive: () => false } });
    assert.equal(result.finished, true);
    assert.equal(h.state.fixes.length, 1);
  });
});
