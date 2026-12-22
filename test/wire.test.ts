import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Exec, ExecResult } from '../src/exec.ts';
import { INSTALL_TIMEOUT_MS, prepareWorkspace } from '../src/wire.ts';

const INSTALL = [['npm.cmd', 'ci']];

function recordingExec(): { exec: Exec; calls: string[][] } {
  const calls: string[][] = [];
  const exec = async (command: string[]): Promise<ExecResult> => {
    calls.push(command);
    return { code: 0, stdout: '', stderr: '', timedOut: false };
  };
  return { exec, calls };
}

async function withDir(run: (dir: string, marker: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'zamu-wire-'));
  try {
    const dir = join(root, 'target');
    await mkdir(join(dir, 'node_modules'), { recursive: true });
    await writeFile(join(dir, 'package-lock.json'), '{"lock":1}');
    await run(dir, join(root, '.zamu', 'install.hash'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const workspace = { ensure: async () => {} };

test('the install runs once, then is skipped while the lockfile and node_modules are unchanged', async () => {
  await withDir(async (dir, marker) => {
    const { exec, calls } = recordingExec();
    await prepareWorkspace(workspace, exec, dir, INSTALL, marker);
    await prepareWorkspace(workspace, exec, dir, INSTALL, marker);
    assert.deepEqual(calls, INSTALL);
  });
});

test('an install gets its own 45 minute limit', async () => {
  await withDir(async (dir) => {
    const limits: (number | undefined)[] = [];
    const exec = async (_command: string[], options: { timeoutMs?: number }): Promise<ExecResult> => {
      limits.push(options.timeoutMs);
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    await prepareWorkspace(workspace, exec, dir, INSTALL);
    assert.deepEqual(limits, [INSTALL_TIMEOUT_MS]);
    assert.equal(INSTALL_TIMEOUT_MS, 45 * 60_000);
  });
});

test('a failed install is tried once more, with one line saying so', async () => {
  await withDir(async (dir) => {
    let calls = 0;
    const exec = async (): Promise<ExecResult> => {
      calls += 1;
      return calls === 1
        ? { code: 1, stdout: '', stderr: 'ENOSPC\nmore detail', timedOut: false }
        : { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    const lines: string[] = [];
    await prepareWorkspace(workspace, exec, dir, INSTALL, undefined, (line) => lines.push(line));
    assert.equal(calls, 2);
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /^install failed, trying once more: npm\.cmd ci failed: ENOSPC$/);
  });
});

test('an install that fails twice gives up with the reason', async () => {
  await withDir(async (dir) => {
    const exec = async (): Promise<ExecResult> => ({ code: 0, stdout: '', stderr: '', timedOut: true });
    await assert.rejects(prepareWorkspace(workspace, exec, dir, INSTALL), /npm\.cmd ci timed out/);
  });
});

test('a changed lockfile runs the install again', async () => {
  await withDir(async (dir, marker) => {
    const { exec, calls } = recordingExec();
    await prepareWorkspace(workspace, exec, dir, INSTALL, marker);
    await writeFile(join(dir, 'package-lock.json'), '{"lock":2}');
    await prepareWorkspace(workspace, exec, dir, INSTALL, marker);
    assert.deepEqual(calls, [...INSTALL, ...INSTALL]);
  });
});

test('a missing node_modules runs the install again', async () => {
  await withDir(async (dir, marker) => {
    const { exec, calls } = recordingExec();
    await prepareWorkspace(workspace, exec, dir, INSTALL, marker);
    await rm(join(dir, 'node_modules'), { recursive: true, force: true });
    await prepareWorkspace(workspace, exec, dir, INSTALL, marker);
    assert.deepEqual(calls, [...INSTALL, ...INSTALL]);
  });
});

test('without a marker the install always runs', async () => {
  await withDir(async (dir) => {
    const { exec, calls } = recordingExec();
    await prepareWorkspace(workspace, exec, dir, INSTALL);
    await prepareWorkspace(workspace, exec, dir, INSTALL);
    assert.equal(calls.length, 2);
  });
});
