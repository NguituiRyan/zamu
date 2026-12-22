import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main, type CliIo } from '../src/cli.ts';
import type { ExecResult } from '../src/exec.ts';
import type { ShiftDeps } from '../src/shift.ts';

const SECRETS = { ANTHROPIC_API_KEY: 'anthropic-test-key-1234', SONAR_TOKEN: 'sonar-test-token-5678' };
const GOOD_CONFIG = { target: { repo: 'owner/zamu' }, sonar: { organization: 'acme', projectKey: 'acme_zamu' } };

function captureIo(cwd: string, env: Record<string, string>, extra: Partial<CliIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { cwd, env, out: (line) => out.push(line), err: (line) => err.push(line), ...extra };
  return { io, out, err };
}

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'zamu-cli-'));
}

async function writeConfig(dir: string, body: unknown): Promise<void> {
  await writeFile(join(dir, 'zamu.config.json'), JSON.stringify(body));
}

// Exec that fails every command, so doctor never touches the real machine.
const failingExec = async (): Promise<ExecResult> => ({ code: 1, stdout: '', stderr: 'not here', timedOut: false });

test('start exits 1 and lists the config problems', async () => {
  const dir = await tempDir();
  try {
    await writeConfig(dir, { target: {} });
    const { io, err } = captureIo(dir, SECRETS);
    assert.equal(await main(['start'], io), 1);
    assert.match(err.join('\n'), /target\.repo is required/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('start exits 1 when a secret is missing and names it', async () => {
  const dir = await tempDir();
  try {
    await writeConfig(dir, GOOD_CONFIG);
    const { io, err } = captureIo(dir, { ANTHROPIC_API_KEY: SECRETS.ANTHROPIC_API_KEY });
    assert.equal(await main(['start'], io), 1);
    assert.match(err.join('\n'), /SONAR_TOKEN not set/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('start exits 2 when a live process holds the shift lock', async () => {
  const dir = await tempDir();
  try {
    await writeConfig(dir, GOOD_CONFIG);
    await mkdir(join(dir, '.zamu'));
    await writeFile(join(dir, '.zamu', 'shift.lock'), JSON.stringify({ pid: 4242, startedAt: new Date().toISOString() }));
    const deps = {
      clock: () => new Date(),
      sleep: async () => {},
      pid: 1,
      isAlive: () => true,
      lockPath: join(dir, '.zamu', 'shift.lock'),
      runsDir: join(dir, 'runs'),
    } as unknown as ShiftDeps;
    const { io, err } = captureIo(dir, SECRETS, {
      wire: () => ({ deps, prepare: async () => {} }),
      startTirion: async () => ({ ok: true, detail: 'ok' }),
    });
    assert.equal(await main(['start'], io), 2);
    assert.match(err.join('\n'), /already running/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('start passes --hours into the config and exits 0 after the shift', async () => {
  const dir = await tempDir();
  try {
    await writeConfig(dir, GOOD_CONFIG);
    let hours = 0;
    const { io } = captureIo(dir, SECRETS, {
      wire: () => ({ deps: {} as ShiftDeps, prepare: async () => {} }),
      startTirion: async () => ({ ok: true, detail: 'ok' }),
      shift: async (options) => {
        hours = options.config.shift.hours;
        return { nightId: 'night-test', finished: true };
      },
    });
    assert.equal(await main(['start', '--hours', '3'], io), 0);
    assert.equal(hours, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('start exits 1 and does not shift when Tirion does not start', async () => {
  const dir = await tempDir();
  try {
    await writeConfig(dir, GOOD_CONFIG);
    let wired = false;
    const { io, err } = captureIo(dir, SECRETS, {
      wire: () => {
        wired = true;
        return { deps: {} as ShiftDeps, prepare: async () => {} };
      },
      startTirion: async () => ({ ok: false, detail: 'no answer' }),
    });
    assert.equal(await main(['start'], io), 1);
    assert.match(err.join('\n'), /Tirion did not start: no answer/);
    assert.equal(wired, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('start rejects a non-positive --hours', async () => {
  const dir = await tempDir();
  try {
    await writeConfig(dir, GOOD_CONFIG);
    const { io, err } = captureIo(dir, SECRETS);
    assert.equal(await main(['start', '--hours', '0'], io), 1);
    assert.match(err.join('\n'), /--hours must be a positive number/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('doctor prints one line per check and no stack when nothing is configured', async () => {
  const dir = await tempDir();
  try {
    const { io, out } = captureIo(dir, {}, { exec: failingExec });
    assert.equal(await main(['doctor'], io), 1);
    assert.ok(out.length >= 5);
    for (const line of out) assert.match(line, /^(ok|FAIL|skip)\s/);
    assert.ok(out.some((line) => /^FAIL\s+config\s+no config file/.test(line)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an unknown command prints usage and exits 1', async () => {
  const dir = await tempDir();
  try {
    const { io, err } = captureIo(dir, {});
    assert.equal(await main(['bogus'], io), 1);
    assert.match(err.join('\n'), /usage: zamu/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('init-target without --yes prints the plan and exits 0', async () => {
  const dir = await tempDir();
  try {
    await writeConfig(dir, GOOD_CONFIG);
    const { io, out } = captureIo(dir, {}, { exec: failingExec });
    assert.equal(await main(['init-target'], io), 0);
    assert.ok(out.some((line) => line.includes('would create night-shift')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('init-target --yes exits 1 with gh\'s message when gh fails', async () => {
  const dir = await tempDir();
  try {
    await writeConfig(dir, GOOD_CONFIG);
    const { io, err } = captureIo(dir, {}, { exec: failingExec });
    assert.equal(await main(['init-target', '--yes'], io), 1);
    assert.match(err.join('\n'), /gh api repos\/owner\/zamu failed: not here/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('init-target exits 1 when there is no config file', async () => {
  const dir = await tempDir();
  try {
    const { io, err } = captureIo(dir, {});
    assert.equal(await main(['init-target'], io), 1);
    assert.match(err.join('\n'), /ENOENT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('status reports that no night is in progress', async () => {
  const dir = await tempDir();
  try {
    const { io, out } = captureIo(dir, {});
    assert.equal(await main(['status'], io), 0);
    assert.deepEqual(out, ['no night in progress']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
