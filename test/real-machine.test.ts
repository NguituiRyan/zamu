import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCrew, type CrewOptions } from '../src/crew/agents.ts';
import type { ZamuConfig } from '../src/config.ts';
import type { Exec, ExecResult } from '../src/exec.ts';
import type { PullRequest } from '../src/github.ts';
import { openLedger, type Ledger } from '../src/ledger.ts';
import type { SonarIssue } from '../src/sonar.ts';
import { runShift, type ShiftDeps } from '../src/shift.ts';
import type { FixInput, FundiResult } from '../src/tirion.ts';
import type { FileChange } from '../src/workspace.ts';
import { prepareWorkspace } from '../src/wire.ts';

// One night with fakes: the same stand-ins as the shift tests, with the real crew, ledger and shift loop.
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

function scripted(): CrewOptions['provider'] {
  return {
    id: 'scripted',
    supports: ['text'],
    generate: async () => ({ content: APPROVE, usage: { inputTokens: 1, outputTokens: 1 } }),
  } as unknown as CrewOptions['provider'];
}

function issue(key: string, rule: string): SonarIssue {
  return { key, rule, file: 'src/a.ts', line: 3, message: 'Fix it', severity: 'MINOR', type: 'CODE_SMELL', debtMinutes: 5 };
}

function nightDeps(dir: string) {
  const runsDir = join(dir, 'runs');
  const state = { now: START, fixes: [] as FixInput[], prs: new Map<string, PullRequest>(), lines: [] as string[] };
  const fix = (): FundiResult => ({ status: 'done', session: 's', omegaSession: 'o', costUsd: 0.25, summary: 'fixed' });
  const crew = createCrew({ config: CONFIG, provider: scripted() });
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
      scout: async (groups) => ({ picks: groups.map((group) => ({ n: group.n, risk: 'low' as const, hint: 'extract a constant' })) }),
    },
    sonar: {
      openIssues: async () => [issue('k1', 'S1192')],
      totals: async () => ({ issues: 1, debtMinutes: 0, lines: 0, coverage: 0 }),
      untested: async () => [],
    },
    attempt: {
      workspace: {
        startBranch: async () => {},
        changes: async () => [CHANGE],
        diff: async () => 'diff --git a/src/a.ts b/src/a.ts',
        snapshot: async () => 'snapshot',
        commit: async () => 'sha1',
        push: async () => {},
      },
      github: {
        ensurePullRequest: async (input) => {
          const pr: PullRequest = { number: state.prs.size + 1, url: `https://example.test/pr/${state.prs.size + 1}`, state: 'OPEN' };
          state.prs.set(input.branch, pr);
          return pr;
        },
        merge: async () => {},
        comment: async () => {},
        label: async () => {},
        find: async (branch) => state.prs.get(branch),
        morning: async () => undefined,
      },
      sonar: { waitForGate: async () => OK_GATE },
      fundi: {
        fix: async (input) => {
          state.fixes.push(input);
          return fix();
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
    report: async () => {},
    echo: (line) => state.lines.push(line),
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
  const dir = await mkdtemp(join(tmpdir(), 'zamu-real-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('one night with fakes: the ledger holds the PR number and link, and the step lines read short', async () => {
  await withDir(async (dir) => {
    const h = nightDeps(dir);
    await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    const ticket = ledger.tickets[0];
    assert.equal(ticket?.status, 'landed');
    assert.equal(ticket?.pr, 1);
    assert.equal(ticket?.prUrl, 'https://example.test/pr/1');
    assert.ok(h.state.lines.some((line) => /\| submit: pull request #1$/.test(line)), 'the submit line names the PR');
    assert.ok(h.state.lines.some((line) => /\| check: checks passed$/.test(line)), 'the check line says checks passed');
    assert.ok(!h.state.lines.some((line) => line.includes(' finished')), 'no generic finished line');
  });
});

test('after a restart the install is skipped when the lockfile and node_modules are unchanged', async () => {
  await withDir(async (dir) => {
    const target = join(dir, 'target');
    await mkdir(join(target, 'node_modules'), { recursive: true });
    await writeFile(join(target, 'package-lock.json'), '{"lock":1}');
    const marker = join(dir, '.zamu', 'install.hash');
    const calls: string[][] = [];
    const exec: Exec = async (command): Promise<ExecResult> => {
      calls.push(command);
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    const workspace = { ensure: async () => {} };
    const install = [['npm.cmd', 'ci']];
    await prepareWorkspace(workspace, exec, target, install, marker);
    // The restart: a new process runs the same preparation against the same working copy.
    await prepareWorkspace(workspace, exec, target, install, marker);
    assert.deepEqual(calls, install, 'the install ran once');
  });
});
