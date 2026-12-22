import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/exec.ts';
import { dropEnv, pickEnv, SECRET_ENV, TARGET_ENV } from '../src/env.ts';
import { hideSecrets } from '../src/redact.ts';
import { createRefusalWait, waitForRefusal } from '../src/shift-refusal.ts';
import { createWorkspace } from '../src/workspace.ts';
import { runShift } from '../src/shift.ts';
import { runAttempt } from '../src/crew/ticket-workflow.ts';
import type { Exec } from '../src/exec.ts';
import type { Ticket } from '../src/ledger.ts';
import { createNightLog } from '../src/night-log.ts';
import { checksRunner, redactingExec, wireShift } from '../src/wire.ts';
import { CONFIG, harness, issue, nightLedger, withDir } from './helpers/shift-harness.ts';

// Point 1: a refused Scout call waits no longer than the shift has left.
test('a refusal wait never sleeps past the time left in the shift', async () => {
  const slept: number[] = [];
  const wait = createRefusalWait({
    clock: () => new Date(0),
    sleep: async (ms: number) => {
      slept.push(ms);
    },
    stop: new AbortController().signal,
    log: { write: async () => {} },
    msLeft: () => 5_000,
  } as Parameters<typeof createRefusalWait>[0]);
  await waitForRefusal(wait, 'rate limited');
  assert.deepEqual(slept, [5_000]);
});

// Point 2: target commands see only the allowed variables; git and gh never see the model or SonarQube secrets.
test('target commands get only allowed variables, and secrets are hidden from output', () => {
  const env = {
    PATH: '/usr/bin',
    ANTHROPIC_API_KEY: 'sk-live-123',
    SONAR_TOKEN: 'sonar-456',
    AWS_SECRET: 'other',
  };
  const target = pickEnv(env, TARGET_ENV);
  assert.equal(target.PATH, '/usr/bin');
  assert.equal(target.ANTHROPIC_API_KEY, undefined);
  assert.equal(target.SONAR_TOKEN, undefined);
  assert.equal(target.AWS_SECRET, undefined);

  const git = dropEnv(env, SECRET_ENV);
  assert.equal(git.PATH, '/usr/bin');
  assert.equal(git.ANTHROPIC_API_KEY, undefined);
  assert.equal(git.SONAR_TOKEN, undefined);

  const shown = hideSecrets('key sk-live-123 and sonar-456', ['sk-live-123', 'sonar-456']);
  assert.equal(shown, 'key [hidden] and [hidden]');
});

// Point 3: a commit stages only the checked paths; a file the checks left behind stays out of the commit.
test('commit stages only the checked paths and leaves other files out', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-stage-'));
  try {
    await run(['git', 'init', '-q'], { cwd: dir });
    await writeFile(join(dir, 'a.txt'), 'hello\n');
    await writeFile(join(dir, 'left-behind.txt'), 'leftover\n');
    const workspace = createWorkspace({
      exec: run,
      dir,
      repo: { url: 'unused' },
      nightBranch: 'zamu/nights',
    });
    await workspace.commit('Fix the thing', ['a.txt']);
    const files = await run(['git', 'show', '--name-only', '--format=', 'HEAD'], { cwd: dir });
    assert.equal(files.stdout.trim(), 'a.txt');
    const status = await run(['git', 'status', '--porcelain'], { cwd: dir });
    assert.match(status.stdout, /\?\? left-behind\.txt/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// A 429 from the model provider: a refusal, which waits rather than failing the shift.
function providerError(status: number): Error {
  return Object.assign(new Error(`Model provider anthropic:claude-haiku-5-5 failed: ${status} rate limited`), { status });
}

// Point 4: a scout refused all night ends the shift on time and plans nothing.
test('a scout refused all night ends the shift on time', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')] });
    h.deps.crew = {
      ...h.deps.crew,
      scout: async () => {
        throw providerError(429);
      },
    };
    const result = await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(result.finished, true);
    assert.ok(h.state.now <= Date.parse(ledger.endsAt) + 60_000, 'the shift ended at its deadline');
    assert.equal(h.state.reports.length, 1);
    assert.equal(ledger.tickets.length, 0);
    assert.ok(!(ledger.seenKeys ?? []).includes('k1'), 'an unanswered issue is not marked seen');
  });
});

// Point 5: an answered batch is never asked again, even after a refusal on the batch that follows it.
test('an answered batch is never asked again', async () => {
  await withDir(async (dir) => {
    const many = Array.from({ length: 60 }, (_, i) => ({ ...issue(`k${i}`, 'S1192'), file: `src/f${i}.ts` }));
    // Each fix costs the whole spend cap, so the shift stops after one ticket and the test is about planning only.
    const h = harness(dir, { issues: many, cost: 5 });
    const asks = new Map<number, number>();
    let refused = false;
    h.deps.crew = {
      ...h.deps.crew,
      scout: async (groups) => {
        const batch = groups[0]?.n ?? 0;
        asks.set(batch, (asks.get(batch) ?? 0) + 1);
        if (batch === 26 && !refused) {
          refused = true;
          throw providerError(429);
        }
        return { picks: groups.map((group) => ({ n: group.n, risk: 'low' as const, hint: 'extract a constant' })) };
      },
    };
    await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(asks.get(1), 1, 'the first batch is asked once');
    assert.equal(asks.get(26), 2, 'the refused batch is asked again once');
    assert.equal(asks.get(51), 1, 'the third batch is asked once');
    assert.equal(ledger.tickets.length, 60, 'every group is in the plan');
  });
});

// Point 9: a check command sees PATH only; git and gh see PATH and the target's secret, never Zamu's two keys.
test('check commands never see Zamu keys, and git and gh never see them either', async () => {
  await withDir(async (dir) => {
    const seen: { command: string[]; env: Readonly<Record<string, string | undefined>> }[] = [];
    const exec: Exec = async (command, options) => {
      seen.push({ command, env: options.env ?? {} });
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    const config = { ...CONFIG, target: { ...CONFIG.target, checks: [['node', '--version']] } };
    const wired = wireShift({
      config,
      env: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-live-123', SONAR_TOKEN: 'sonar-456', AWS_SECRET: 'other' },
      cwd: dir,
      nightId: 'n1',
      out: () => {},
      exec,
    });
    await wired.deps.attempt.runChecks();
    await wired.deps.attempt.workspace.startBranch('zamu/n1/t-001');
    await wired.deps.attempt.github.comment(1, 'hello');
    const check = seen.find((call) => call.command[0] === 'node');
    const git = seen.find((call) => call.command[0] === 'git');
    const gh = seen.find((call) => call.command[0] === 'gh');
    assert.ok(check && git && gh, 'a check, a git and a gh command ran');
    assert.equal(check.env.PATH, '/usr/bin');
    assert.equal(check.env.AWS_SECRET, undefined, 'a check does not see AWS_SECRET');
    assert.equal(check.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(check.env.SONAR_TOKEN, undefined);
    for (const call of [git, gh]) {
      assert.equal(call.env.PATH, '/usr/bin');
      assert.equal(call.env.AWS_SECRET, 'other');
      assert.equal(call.env.ANTHROPIC_API_KEY, undefined, 'git and gh do not see ANTHROPIC_API_KEY');
      assert.equal(call.env.SONAR_TOKEN, undefined, 'git and gh do not see SONAR_TOKEN');
    }
  });
});

function ticket(): Ticket {
  return {
    id: 'T-001',
    rule: 'S1192',
    file: 'src/a.ts',
    issues: [{ key: 'k1', line: 3, message: 'Define a constant' }],
    debtMinutes: 5,
    status: 'working',
    attempt: 1,
    branch: 'zamu/n1/t-001',
    costUsd: 0,
    tirionSessions: [],
  };
}

// Point 6: a secret printed by a failing check reaches no ledger entry, log line or gh call.
test('a secret in a failed check reaches no ledger, log or gh call', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')] });
    const commands: string[][] = [];
    const raw: Exec = async (command) => {
      commands.push(command);
      return { code: 1, stdout: 'token is sonar-456', stderr: 'auth failed for sonar-456', timedOut: false };
    };
    h.deps.attempt.runChecks = checksRunner(redactingExec(raw, ['sonar-456']), dir, [['npm.cmd', 'test']]);
    const log = createNightLog({ dir, echo: () => {} });
    const lines: string[] = [];
    const writes: Promise<void>[] = [];
    const result = await runAttempt({
      ticket: ticket(),
      attempt: 1,
      checkpointFile: join(dir, 'attempt-1.json'),
      deps: h.deps.attempt,
      onStep: (line) => {
        lines.push(line);
        writes.push(log.write('crew', line));
      },
    });
    await Promise.all(writes);
    assert.equal(result.outcome, 'send_back');
    assert.match(result.reason, /\[hidden\]/);
    assert.ok(!JSON.stringify(result).includes('sonar-456'), 'the result holds no secret');
    assert.ok(!lines.some((line) => line.includes('sonar-456')), 'no step line holds the secret');
    const text = await readFile(join(dir, 'night-shift.log'), 'utf8');
    assert.ok(!text.includes('sonar-456'), 'the night log holds no secret');
    assert.equal(commands.filter((command) => command[0] === 'gh').length, 0, 'no gh call was made');
  });
});

// Point 7: a file a check creates is not committed; only the ticket's checked paths are.
test('a check that creates a new file while it runs commits only the ticket path', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')] });
    const commits: string[][] = [];
    h.deps.attempt.workspace.commit = async (_message, paths) => {
      commits.push([...paths]);
      return 'abc123';
    };
    h.deps.attempt.runChecks = async () => {
      await writeFile(join(dir, 'new.txt'), 'made by a check\n');
      return { ok: true };
    };
    const result = await runAttempt({ ticket: ticket(), attempt: 1, checkpointFile: join(dir, 'attempt-1.json'), deps: h.deps.attempt });
    assert.equal(result.outcome, 'landed');
    assert.deepEqual(commits, [['src/a.ts']]);
  });
});

// Point 8: a checked file that changes while the checks run is not committed.
test('a checked file changed while the checks ran is not committed', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')] });
    let content = 'original';
    const commits: string[][] = [];
    h.deps.attempt.workspace.snapshot = async (paths) => `${paths.join(',')}:${content}`;
    h.deps.attempt.workspace.commit = async (_message, paths) => {
      commits.push([...paths]);
      return 'abc123';
    };
    h.deps.attempt.runChecks = async () => {
      content = 'changed by a check';
      return { ok: true };
    };
    const result = await runAttempt({ ticket: ticket(), attempt: 1, checkpointFile: join(dir, 'attempt-1.json'), deps: h.deps.attempt });
    assert.equal(result.outcome, 'send_back');
    assert.equal(result.reason, 'a checked file changed while the checks ran; nothing was committed');
    assert.deepEqual(commits, []);
  });
});
