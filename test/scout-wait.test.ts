import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCrew, type CrewOptions } from '../src/crew/agents.ts';
import type { ZamuConfig } from '../src/config.ts';
import type { PullRequest } from '../src/github.ts';
import { openLedger, type Ledger } from '../src/ledger.ts';
import type { SonarIssue } from '../src/sonar.ts';
import { runShift, type ShiftDeps } from '../src/shift.ts';
import type { FundiResult } from '../src/tirion.ts';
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
const START = Date.parse('2027-01-01T20:00:00Z');

// A provider error as Omega throws it for a refused call: a status on the error, and the provider's text.
function providerError(status: number): Error {
  return Object.assign(new Error(`Model provider anthropic:claude-haiku-5-5 failed: ${status} rate limited`), { status });
}

// The inspector's provider: each refused status is thrown in turn, then every call approves.
function scripted(refusals: number[]): CrewOptions['provider'] {
  const queue = [...refusals];
  return {
    id: 'scripted',
    supports: ['text'],
    generate: async () => {
      const status = queue.shift();
      if (status !== undefined) throw providerError(status);
      return { content: APPROVE, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  } as unknown as CrewOptions['provider'];
}

function issue(key: string, rule: string): SonarIssue {
  return { key, rule, file: 'src/a.ts', line: 3, message: 'Fix it', severity: 'MINOR', type: 'CODE_SMELL', debtMinutes: 5 };
}

interface HarnessOptions {
  issues: SonarIssue[];
  // Statuses the scout's calls are refused with, in call order; later calls answer.
  scoutFails?: number[];
  // Statuses the inspector's calls are refused with, in call order; later calls approve.
  inspectorFails?: number[];
}

function harness(dir: string, options: HarnessOptions) {
  const runsDir = join(dir, 'runs');
  const stop = new AbortController();
  const crew = createCrew({ config: CONFIG, provider: scripted(options.inspectorFails ?? []) });
  const scoutFails = [...(options.scoutFails ?? [])];
  const state = {
    now: START,
    asks: 0,
    fixes: 0,
    commits: 0,
    merges: 0,
    lines: [] as string[],
    prs: new Map<string, PullRequest>(),
  };
  const fix = async (): Promise<FundiResult> => {
    state.fixes += 1;
    return { status: 'done', session: 's', omegaSession: 'o', costUsd: 0.25, summary: 'fixed' };
  };
  const deps: ShiftDeps = {
    clock: () => new Date(state.now),
    sleep: async (ms) => {
      state.now += ms;
    },
    pid: 4242,
    isAlive: () => false,
    lockPath: join(dir, 'shift.lock'),
    runsDir,
    crew: {
      ...crew,
      scout: async (groups) => {
        state.asks += 1;
        const status = scoutFails.shift();
        if (status !== undefined) throw providerError(status);
        return { picks: groups.map((group) => ({ n: group.n, risk: 'low' as const, hint: 'extract a constant' })) };
      },
    },
    sonar: {
      openIssues: async () => [...options.issues],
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
          return pr;
        },
        merge: async () => {
          state.merges += 1;
        },
        comment: async () => {},
        label: async () => {},
        find: async (branch) => state.prs.get(branch),
      },
      sonar: { waitForGate: async () => OK_GATE },
      fundi: { fix },
      runChecks: async () => ({ ok: true }),
      limits: CONFIG.limits,
      runtime: crew.runtime,
      inspector: crew.inspector,
      runStorePath: join(dir, 'runs.json'),
      gate: { timeoutMs: 1000, pollMs: 1 },
      diffChars: 10_000,
    },
    report: async () => {},
    echo: (line) => state.lines.push(line),
    stop: stop.signal,
  };
  return { deps, state, runsDir };
}

async function nightLedger(runsDir: string): Promise<Ledger> {
  const names = await readdir(runsDir);
  const store = await openLedger(join(runsDir, names[0] ?? ''));
  assert.ok(store, 'a night was written');
  return store.ledger();
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-scout-wait-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('a scout refused with 429 and then 529 waits, asks again and plans with its hint', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1')], scoutFails: [429, 529] });
    await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(h.state.asks, 3, 'the scout was asked three times');
    assert.equal(ledger.tickets[0]?.hint, 'extract a constant');
    assert.equal(ledger.tickets[0]?.status, 'landed');
    assert.equal(h.state.lines.filter((line) => line.includes('trying again in 5 minutes')).length, 1, 'the wait is logged once');
    assert.ok(!h.state.lines.some((line) => line.includes('went by debt')), 'no batch went by debt');
  });
});

test('an inspector refused twice with 429 lands the ticket on its first attempt, and no finished step runs twice', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1')], inspectorFails: [429, 429] });
    await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    const ticket = ledger.tickets[0];
    assert.equal(ticket?.status, 'landed');
    assert.equal(ticket?.attempt, 1, 'the refusals used up no attempt');
    assert.equal(h.state.fixes, 1, 'the fix ran once');
    assert.equal(h.state.commits, 1, 'the commit was made once');
    assert.equal(h.state.merges, 1, 'the ticket was merged once');
    assert.equal(h.state.lines.filter((line) => line.includes('trying again in 5 minutes')).length, 1, 'the wait is logged once');
  });
});
