import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Exec, ExecResult } from '../src/exec.ts';
import { prepareWorkspace } from '../src/wire.ts';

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
