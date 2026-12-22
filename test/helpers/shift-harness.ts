import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCrew, type CrewOptions } from '../../src/crew/agents.ts';
import type { ZamuConfig } from '../../src/config.ts';
import type { PullRequest } from '../../src/github.ts';
import { openLedger, type Ledger } from '../../src/ledger.ts';
import type { SonarIssue } from '../../src/sonar.ts';
import type { ShiftDeps } from '../../src/shift.ts';
import type { FixInput, FundiResult } from '../../src/tirion.ts';
import type { FileChange } from '../../src/workspace.ts';

export const CONFIG: ZamuConfig = {
  target: { repo: 'owner/zamu', nightBranch: 'zamu/nights', workspace: 'workspace', install: [], checks: [] },
  sonar: { host: 'https://sonar.test', organization: 'org', projectKey: 'proj' },
  shift: { hours: 2, maxUsd: 5, patrolMinutes: 10, maxAttempts: 2 },
  limits: { maxFiles: 5, maxChangedLines: 200, handsOff: [] },
  tirion: { command: 'tirion', model: 'claude-haiku-5-5', providerProfile: 'anthropic', timeoutSeconds: 900 },
  agents: { model: 'claude-haiku-5-5' },
};

export const CHANGE: FileChange = { path: 'src/a.ts', added: 1, removed: 1, status: 'modified' };
export const OK_GATE = { status: 'OK' as const, conditions: [], issues: [], url: 'https://example.test/sonar' };
export const APPROVE = '{"verdict":"approve","reason":"looks right"}';
export const SEND_BACK = '{"verdict":"send_back","reason":"drop the mock"}';
export const START = Date.parse('2027-01-01T20:00:00Z');

export interface HarnessOptions {
  issues: SonarIssue[];
  laterIssues?: SonarIssue[];
  answers?: string[];
  hours?: number;
  maxUsd?: number;
  cost?: number;
  // The fix result for the nth call of Tirion.
  fix?: (call: number) => FundiResult;
}

export interface State {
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
export function scripted(answers: string[]): CrewOptions['provider'] {
  const queue = [...answers];
  return {
    id: 'scripted',
    supports: ['text'],
    generate: async () => ({ content: queue.shift() ?? APPROVE, usage: { inputTokens: 1, outputTokens: 1 } }),
  } as unknown as CrewOptions['provider'];
}

export function issue(key: string, rule: string): SonarIssue {
  return { key, rule, file: 'src/a.ts', line: 3, message: 'Fix it', severity: 'MINOR', type: 'CODE_SMELL', debtMinutes: 5 };
}

export function harness(dir: string, options: HarnessOptions) {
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

export async function nightLedger(runsDir: string): Promise<Ledger> {
  const names = await readdir(runsDir);
  const store = await openLedger(join(runsDir, names[0] ?? ''));
  assert.ok(store, 'a night was written');
  return store.ledger();
}

export async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-shift-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
