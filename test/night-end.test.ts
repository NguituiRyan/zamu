import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCrew, type CrewOptions } from '../src/crew/agents.ts';
import type { ZamuConfig } from '../src/config.ts';
import { run } from '../src/exec.ts';
import { openLedger, type Ledger } from '../src/ledger.ts';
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
