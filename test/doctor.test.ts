import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runDoctor, type Check } from '../src/doctor.ts';
import type { Exec, ExecResult } from '../src/exec.ts';

const ENV = { ANTHROPIC_API_KEY: 'anthropic-test-key-1234', SONAR_TOKEN: 'sonar-test-token-5678' };
const CONFIG = { target: { repo: 'owner/zamu' }, sonar: { organization: 'acme', projectKey: 'acme_zamu' } };

// Answers every probe with success, except the night branch's ls-remote, which answers with the given code.
function fakeExec(lsRemoteCode: number): { exec: Exec; calls: string[][] } {
  const calls: string[][] = [];
  const exec = async (command: string[]): Promise<ExecResult> => {
    calls.push(command);
    const code = command.includes('ls-remote') ? lsRemoteCode : 0;
    return { code, stdout: code === 0 ? 'abc\trefs/heads/night-shift' : '', stderr: '', timedOut: false };
  };
  return { exec, calls };
}

async function doctorWith(lsRemoteCode: number): Promise<{ checks: Check[]; calls: string[][] }> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-doctor-'));
  try {
    const configPath = join(dir, 'zamu.config.json');
    await writeFile(configPath, JSON.stringify(CONFIG));
    const { exec, calls } = fakeExec(lsRemoteCode);
    const checks = await runDoctor({
      cwd: dir,
      env: ENV,
      configPath,
      exec,
      transport: async () => {
        throw new Error('offline in tests');
      },
      version: 'v24.0.0',
      startTirion: async () => ({ ok: true, detail: 'Tirion answered' }),
    });
    return { checks, calls };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function checkNamed(checks: Check[], name: string): Check {
  const found = checks.find((check) => check.name === name);
  assert.ok(found, `a ${name} check is listed`);
  return found;
}

test('the night branch is looked up on GitHub with git ls-remote, not in the local working copy', async () => {
  const { checks, calls } = await doctorWith(0);
  const lookup = calls.find((command) => command.includes('ls-remote'));
  assert.ok(lookup, 'git ls-remote runs');
  assert.equal(lookup[0], 'git');
  assert.ok(lookup.includes('https://github.com/owner/zamu.git'));
  assert.equal(checkNamed(checks, 'night branch').status, 'ok');
});

test('a night branch missing on GitHub fails its check', async () => {
  const { checks } = await doctorWith(2);
  const check = checkNamed(checks, 'night branch');
  assert.equal(check.status, 'fail');
  assert.match(check.detail, /is not on https:\/\/github\.com\/owner\/zamu\.git/);
});
