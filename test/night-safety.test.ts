import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/exec.ts';
import { dropEnv, pickEnv, SECRET_ENV, TARGET_ENV } from '../src/env.ts';
import { hideSecrets } from '../src/redact.ts';
import { createRefusalWait, waitForRefusal } from '../src/shift-refusal.ts';
import { createWorkspace } from '../src/workspace.ts';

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
