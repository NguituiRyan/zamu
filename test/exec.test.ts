import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLaunch, run } from '../src/exec.ts';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-exec-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const node = process.execPath;

test('run returns stdout and exit code 0 for a successful command', async () => {
  await withTempDir(async (dir) => {
    const result = await run([node, '-e', 'process.stdout.write("hi")'], { cwd: dir });
    assert.deepEqual(result, { code: 0, stdout: 'hi', stderr: '', timedOut: false });
  });
});

test('run reports a non-zero exit code and stderr', async () => {
  await withTempDir(async (dir) => {
    const result = await run([node, '-e', 'process.stderr.write("bad"); process.exit(3)'], {
      cwd: dir,
    });
    assert.equal(result.code, 3);
    assert.equal(result.stderr, 'bad');
    assert.equal(result.timedOut, false);
  });
});

test('run writes the input to standard input', async () => {
  await withTempDir(async (dir) => {
    const result = await run(
      [node, '-e', 'process.stdin.pipe(process.stdout)'],
      { cwd: dir, input: 'from stdin' },
    );
    assert.equal(result.stdout, 'from stdin');
  });
});

test('run passes the given environment', async () => {
  await withTempDir(async (dir) => {
    const result = await run([node, '-e', 'process.stdout.write(process.env.ZAMU_TEST ?? "")'], {
      cwd: dir,
      env: { ...process.env, ZAMU_TEST: 'set' },
    });
    assert.equal(result.stdout, 'set');
  });
});

test('run kills a command that outlives timeoutMs and reports timedOut', async () => {
  await withTempDir(async (dir) => {
    const result = await run([node, '-e', 'setInterval(() => {}, 1000)'], {
      cwd: dir,
      timeoutMs: 200,
    });
    assert.equal(result.timedOut, true);
    assert.notEqual(result.code, 0);
  });
});

test('run stops a command when the signal aborts', async () => {
  await withTempDir(async (dir) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const result = await run([node, '-e', 'setInterval(() => {}, 1000)'], {
      cwd: dir,
      signal: controller.signal,
    });
    assert.equal(result.timedOut, false);
    assert.notEqual(result.code, 0);
  });
});

test('run rejects when the program does not exist', async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(run(['zamu-no-such-program-xyz'], { cwd: dir }));
  });
});

test('buildLaunch runs npm and npx through cmd.exe on Windows', () => {
  assert.deepEqual(buildLaunch(['npm.cmd', 'run', 'typecheck'], 'win32'), {
    file: process.env.ComSpec ?? 'cmd.exe',
    args: ['/d', '/s', '/c', '""npm.cmd" "run" "typecheck""'],
    windowsVerbatimArguments: true,
  });
  assert.equal(buildLaunch(['npx', 'tsc'], 'win32').windowsVerbatimArguments, true);
});

test('buildLaunch launches other commands directly, and npm directly off Windows', () => {
  assert.deepEqual(buildLaunch(['git', 'status'], 'win32'), {
    file: 'git',
    args: ['status'],
    windowsVerbatimArguments: false,
  });
  assert.deepEqual(buildLaunch(['npm', 'test'], 'linux'), {
    file: 'npm',
    args: ['test'],
    windowsVerbatimArguments: false,
  });
});

test('buildLaunch refuses Windows arguments that cmd.exe cannot quote safely', () => {
  assert.throws(() => buildLaunch(['npm', 'run', '100%'], 'win32'), /cmd\.exe/);
  assert.throws(() => buildLaunch(['npm', 'run', 'a"b'], 'win32'), /cmd\.exe/);
  assert.throws(() => buildLaunch(['npm', 'run', 'a\nb'], 'win32'), /cmd\.exe/);
});
