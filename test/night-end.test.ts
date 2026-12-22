import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCrew, type CrewOptions } from '../src/crew/agents.ts';
import type { ZamuConfig } from '../src/config.ts';
import { run } from '../src/exec.ts';
import { createLedger, openLedger, type Ledger, type Ticket } from '../src/ledger.ts';
import { createGitHub } from '../src/github.ts';
import { workTicket, type TicketContext } from '../src/shift-tickets.ts';
import type { AttemptResult } from '../src/crew/ticket-workflow.ts';
import { wireShift } from '../src/wire.ts';
import { createWorkspace } from '../src/workspace.ts';
import { runShift, type ShiftDeps } from '../src/shift.ts';

const CONFIG: ZamuConfig = {
  target: { repo: 'owner/zamu', nightBranch: 'zamu/nights', workspace: 'workspace', install: [], checks: [] },
  sonar: { host: 'https://sonar.test', organization: 'org', projectKey: 'proj' },
  shift: { hours: 2, maxUsd: 5, patrolMinutes: 10, maxAttempts: 2 },
  limits: { maxFiles: 5, maxChangedLines: 200, handsOff: [] },
  tirion: { command: 'tirion', model: 'claude-haiku-5-5', providerProfile: 'anthropic', timeoutSeconds: 900 },
  agents: { model: 'claude-haiku-5-5' },
};

const START = Date.parse('2027-01-01T20:00:00Z');

async function withDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-end-'));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// A shift with no SonarQube issues: nothing to plan, nothing to work on; only the closing steps matter here.
function shiftDeps(dir: string, now: { ms: number }): ShiftDeps {
  const provider = {
    id: 'scripted',
    supports: ['text'],
    generate: async () => ({ content: '{"verdict":"approve","reason":"ok"}', usage: { inputTokens: 1, outputTokens: 1 } }),
  } as unknown as CrewOptions['provider'];
  return {
    clock: () => new Date(now.ms),
    sleep: async (ms) => {
      now.ms += ms;
    },
    pid: 4242,
    isAlive: () => false,
    lockPath: join(dir, 'shift.lock'),
    runsDir: join(dir, 'runs'),
    crew: createCrew({ config: CONFIG, provider }),
    sonar: {
      openIssues: async () => [],
      totals: async () => ({ issues: 0, debtMinutes: 0, lines: 0, coverage: 0 }),
      untested: async () => [],
    },
    attempt: {} as ShiftDeps['attempt'],
    report: async () => {},
    echo: () => {},
  };
}

async function nightLedger(runsDir: string): Promise<Ledger> {
  const names = await readdir(runsDir);
  const store = await openLedger(join(runsDir, names[0] ?? ''));
  assert.ok(store, 'a night was written');
  return store.ledger();
}

// Point 1: the result is given ten seconds after the command exits, even while a detached grandchild holds its pipe.
test('a command whose grandchild keeps the output pipe open gives its result after the command exits', { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-pipe-'));
  const pidFile = join(dir, 'grandchild.pid');
  const script = [
    "const { spawn } = require('node:child_process');",
    "const { writeFileSync } = require('node:fs');",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });",
    `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
    'child.unref();',
  ].join('\n');
  try {
    const started = Date.now();
    const result = await run([process.execPath, '-e', script], { cwd: dir });
    const elapsed = Date.now() - started;
    assert.equal(result.code, 0);
    assert.equal(result.timedOut, false);
    assert.ok(elapsed >= 9_000, `the result came after ${elapsed} ms, before the ten seconds`);
  } finally {
    const pid = Number(await readFile(pidFile, 'utf8').catch(() => 'NaN'));
    if (Number.isInteger(pid)) {
      try {
        process.kill(pid);
      } catch {
        // The grandchild has already gone.
      }
    }
    // The killed grandchild may still hold the folder for a moment on Windows, so removal is retried.
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

// Point 3: a crash after finishedAt is saved closes the night again on resume, without a second morning pull request.
test('a night that ended before a crash is closed again on resume, keeping its finishedAt', async () => {
  await withDir(async (dir) => {
    const now = { ms: START };
    const deps = shiftDeps(dir, now);
    let reportCalls = 0;
    let pulls = 0;
    let pull: { number: number; url: string } | undefined;
    deps.morning = async () => {
      if (pull === undefined) {
        pulls += 1;
        pull = { number: 1, url: 'https://example.test/pr/1' };
      }
      return pull;
    };
    deps.report = async () => {
      reportCalls += 1;
      if (reportCalls === 1) throw new Error('crash before the report was written');
    };

    await assert.rejects(runShift({ config: CONFIG, deps }), /crash before the report/);
    const crashed = await nightLedger(deps.runsDir);
    assert.ok(crashed.finishedAt, 'finishedAt was saved before the crash');
    assert.equal(crashed.closedAt, undefined);

    const again = await runShift({ config: CONFIG, deps });
    const ledger = await nightLedger(deps.runsDir);
    assert.equal(again.finished, true);
    assert.equal(ledger.finishedAt, crashed.finishedAt);
    assert.ok(ledger.closedAt, 'the night is closed after the report');
    assert.equal(reportCalls, 2);
    assert.equal(pulls, 1);
    assert.equal(ledger.tickets.length, 0);
  });
});

// Point 5: a command past its timeoutMs returns timedOut, even while a detached grandchild holds its pipe.
test('a command past its timeoutMs returns timedOut within the give-up window', { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-timeout-'));
  const pidFile = join(dir, 'grandchild.pid');
  const script = [
    "const { spawn } = require('node:child_process');",
    "const { writeFileSync } = require('node:fs');",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });",
    `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
    'setInterval(() => {}, 1000);',
  ].join('\n');
  try {
    const started = Date.now();
    const result = await run([process.execPath, '-e', script], { cwd: dir, timeoutMs: 2_000 });
    const elapsed = Date.now() - started;
    assert.equal(result.timedOut, true);
    assert.ok(elapsed <= 2_000 + 12_000, `the result came after ${elapsed} ms, past timeoutMs plus about twelve seconds`);
  } finally {
    const pid = Number(await readFile(pidFile, 'utf8').catch(() => 'NaN'));
    if (Number.isInteger(pid)) {
      try {
        process.kill(pid);
      } catch {
        // The grandchild has already gone.
      }
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

// Point 6: a working copy whose remote default branch is the night branch is refused, and merge never runs gh pr merge.
test('workspace.ensure and github.merge refuse a night branch that is the default branch', async () => {
  await withDir(async (dir) => {
    const work = join(dir, 'work');
    await mkdir(join(work, '.git'), { recursive: true });
    const repoUrl = 'https://example.test/owner/zamu.git';
    const ok = { code: 0, stdout: '', stderr: '', timedOut: false };
    const calls: string[][] = [];
    const exec = async (command: string[]) => {
      calls.push(command);
      const text = command.join(' ');
      if (text.startsWith('git remote get-url')) return { ...ok, stdout: `${repoUrl}\n` };
      if (text.includes('--symref')) return { ...ok, stdout: 'ref: refs/heads/zamu/nights\tHEAD\n' };
      if (text.startsWith('gh pr view')) return { ...ok, stdout: JSON.stringify({ number: 5, url: 'https://example.test/pr/5', state: 'OPEN', baseRefName: 'zamu/nights' }) };
      if (text.startsWith('gh repo view')) return { ...ok, stdout: JSON.stringify({ defaultBranchRef: { name: 'zamu/nights' } }) };
      return ok;
    };
    const workspace = createWorkspace({ exec, dir: work, repo: { url: repoUrl }, nightBranch: 'zamu/nights' });
    await assert.rejects(workspace.ensure(), /default branch/);

    const github = createGitHub({ exec, repo: 'owner/zamu', nightBranch: 'zamu/nights' });
    await assert.rejects(github.merge(5, 'abc123'), /is the default branch/);
    assert.equal(calls.some((command) => command[0] === 'gh' && command[1] === 'pr' && command[2] === 'merge'), false);
  });
});

// Point 7: the spend is saved to the ledger on disk after a step, while the ticket is still working.
test('the spend is in the ledger on disk after a step, before the ticket ends', async () => {
  await withDir(async (dir) => {
    const ticket: Ticket = {
      id: 'T-001',
      rule: 'S1192',
      ruleName: 'Duplicated literals',
      file: 'src/a.ts',
      issues: [{ key: 'k1', line: 3, message: 'Define a constant' }],
      debtMinutes: 5,
      status: 'todo',
      attempt: 0,
      branch: 'zamu/n1/t-001-s1192-src-a',
      costUsd: 0,
      tirionSessions: [],
    };
    const store = await createLedger(dir, { nightId: 'n1', startedAt: new Date(START).toISOString(), endsAt: new Date(START + 3_600_000).toISOString(), restarts: [], costUsd: 0, tickets: [ticket], seenKeys: [] });
    let seen: Ledger | undefined;
    let attemptBegun = false;
    const ctx = {
      store,
      dir,
      log: { write: async () => {} },
      stop: new AbortController().signal,
      clock: () => new Date(START),
      sleep: async () => {},
      repo: 'owner/zamu',
      maxAttempts: 2,
      attemptDeps: {},
      runAttempt: async (input: { onStep: (line: string, data: object) => void }): Promise<AttemptResult> => {
        attemptBegun = true;
        input.onStep('fix finished', {});
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          seen = (await openLedger(dir))?.ledger();
          if (seen?.costUsd === 0.25) break;
          await new Promise((resolveWait) => setTimeout(resolveWait, 20));
        }
        return { ok: true, outcome: 'landed', reason: 'ok' } as unknown as AttemptResult;
      },
      networkWaitMs: 0,
      spentUsd: () => (attemptBegun ? 0.25 : 0),
      takeSession: () => undefined,
      network: { failures: 0 },
      refusal: { clock: () => new Date(START), sleep: async () => {}, stop: undefined, log: { write: async () => {} }, lastLogged: 0, totalMs: 0 },
    } as unknown as TicketContext;
    await workTicket(ctx, ticket);
    assert.equal(seen?.costUsd, 0.25);
    assert.equal(seen?.tickets[0]?.status, 'working');
  });
});

// A save of the spend that fails during a step is one log line: no unhandled rejection, the attempt lands, and the next step saves the cost.
test('a failed spend save is logged, the attempt lands, and the next step saves the cost', async () => {
  await withDir(async (dir) => {
    const ticket: Ticket = {
      id: 'T-001',
      rule: 'S1192',
      ruleName: 'Duplicated literals',
      file: 'src/a.ts',
      issues: [{ key: 'k1', line: 3, message: 'Define a constant' }],
      debtMinutes: 5,
      status: 'todo',
      attempt: 0,
      branch: 'zamu/n1/t-001-s1192-src-a',
      costUsd: 0,
      tirionSessions: [],
    };
    const store = await createLedger(dir, { nightId: 'n1', startedAt: new Date(START).toISOString(), endsAt: new Date(START + 3_600_000).toISOString(), restarts: [], costUsd: 0, tickets: [ticket], seenKeys: [] });
    let attemptBegun = false;
    let failed = false;
    // The ledger's update rejects once, during a step of the attempt.
    const flaky = {
      ...store,
      update: async (change: (draft: Ledger) => void) => {
        if (attemptBegun && !failed) {
          failed = true;
          throw new Error('ledger file is held');
        }
        return store.update(change);
      },
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    const lines: string[] = [];
    let midAttemptCost: number | undefined;
    const ctx = {
      store: flaky,
      dir,
      log: {
        write: async (_who: string, text: string) => {
          lines.push(text);
        },
      },
      stop: new AbortController().signal,
      clock: () => new Date(START),
      sleep: async () => {},
      repo: 'owner/zamu',
      maxAttempts: 2,
      attemptDeps: {},
      runAttempt: async (input: { onStep: (line: string, data: object) => void }): Promise<AttemptResult> => {
        attemptBegun = true;
        process.once('unhandledRejection', onUnhandled);
        input.onStep('fix finished', {});
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
        input.onStep('check finished', {});
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          midAttemptCost = (await openLedger(dir))?.ledger().costUsd;
          if (midAttemptCost === 0.25) break;
          await new Promise((resolveWait) => setTimeout(resolveWait, 20));
        }
        return { ok: true, outcome: 'landed', reason: 'ok' } as unknown as AttemptResult;
      },
      networkWaitMs: 0,
      spentUsd: () => (attemptBegun ? 0.25 : 0),
      takeSession: () => undefined,
      network: { failures: 0 },
      refusal: { clock: () => new Date(START), sleep: async () => {}, stop: undefined, log: { write: async () => {} }, lastLogged: 0, totalMs: 0 },
    } as unknown as TicketContext;
    try {
      await workTicket(ctx, ticket);
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
    }
    assert.deepEqual(unhandled, [], 'no rejection went unhandled');
    assert.equal(store.ledger().tickets[0]?.status, 'landed');
    assert.ok(lines.includes('the cost so far could not be saved: ledger file is held; the next step saves it'), 'the failed save is one log line');
    assert.equal(midAttemptCost, 0.25, 'the next step saved the cost');
  });
});

// Point 8: with the spending cap reached, the report is written without a model call; without it, the Clerk is called once.
async function reportWith(capReachedAt: string | undefined): Promise<{ calls: number; files: string[] }> {
  return withDirResult(async (dir) => {
    let calls = 0;
    const provider = {
      id: 'scripted',
      supports: ['text'],
      generate: async () => {
        calls += 1;
        return { content: '{"headline":"Quiet night","opening":"Nothing to report."}', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    } as unknown as CrewOptions['provider'];
    const wired = wireShift({ config: CONFIG, env: {}, cwd: dir, nightId: 'n1', out: () => {}, provider, exec: undefined });
    const store = await createLedger(dir, {
      nightId: 'n1',
      startedAt: new Date(START).toISOString(),
      endsAt: new Date(START + 3_600_000).toISOString(),
      restarts: [],
      costUsd: 0,
      tickets: [],
      seenKeys: [],
      finishedAt: new Date(START + 3_600_000).toISOString(),
      ...(capReachedAt === undefined ? {} : { capReachedAt }),
    });
    await wired.deps.report(dir, store.ledger()).catch(() => undefined);
    const files = await readdir(dir);
    return { calls, files };
  });
}

test('with capReachedAt the report is written without a model call', async () => {
  const result = await reportWith('2027-01-01T20:30:00Z');
  assert.equal(result.calls, 0);
  assert.ok(result.files.includes('morning-report.md'), 'the report was written');
});

test('without capReachedAt the Clerk is called once for the report', async () => {
  const result = await reportWith(undefined);
  assert.equal(result.calls, 1);
});

async function withDirResult<T>(body: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-report-'));
  try {
    return await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
