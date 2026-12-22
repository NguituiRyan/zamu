import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { test } from 'node:test';
import { main, type CliIo } from '../src/cli.ts';
import type { ZamuConfig } from '../src/config.ts';
import { taskkillPath, type Exec, type ExecResult } from '../src/exec.ts';
import { initTarget } from '../src/init-target.ts';

const SECRETS = { ANTHROPIC_API_KEY: 'anthropic-test-key-1234', SONAR_TOKEN: 'sonar-test-token-5678' };
const GOOD_CONFIG = { target: { repo: 'owner/zamu' }, sonar: { organization: 'acme', projectKey: 'acme_zamu' } };
const LEDGER = {
  nightId: 'night-known',
  startedAt: '2025-01-01T00:00:00.000Z',
  endsAt: '2025-01-01T07:00:00.000Z',
  restarts: [],
  costUsd: 0,
  tickets: [],
};

async function withTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-typed-'));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function seedNight(dir: string): Promise<void> {
  await writeFile(join(dir, 'zamu.config.json'), JSON.stringify(GOOD_CONFIG));
  await mkdir(join(dir, 'runs', 'night-known'), { recursive: true });
  await writeFile(join(dir, 'runs', 'night-known', 'ledger.json'), JSON.stringify(LEDGER));
}

// The clerk is replaced by a fixed answer, so no model is called.
function captureIo(cwd: string): { io: CliIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    cwd,
    env: SECRETS,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    clerk: async () => ({ headline: 'Quiet night', opening: 'Nothing landed.' }),
  };
  return { io, out, err };
}

function configFor(): ZamuConfig {
  return {
    target: { repo: 'owner/zamu', nightBranch: 'night-shift', workspace: '.zamu/workspace', install: [], checks: [] },
    sonar: { host: 'https://sonarcloud.io', organization: 'acme', projectKey: 'acme_zamu' },
    shift: { hours: 7, maxUsd: 5, patrolMinutes: 10, maxAttempts: 2 },
    limits: { maxFiles: 3, maxChangedLines: 120, handsOff: [] },
    tirion: { command: 'tirion', model: 'claude-haiku-5-5', providerProfile: 'anthropic', timeoutSeconds: 900 },
    agents: { model: 'anthropic:claude-haiku-5-5' },
  };
}

function ok(stdout = ''): ExecResult {
  return { code: 0, stdout, stderr: '', timedOut: false };
}

function notFound(): ExecResult {
  return { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)', timedOut: false };
}

test('an unknown night id and ids that are paths are refused, and no file is written', async () => {
  await withTempDir(async (dir) => {
    await seedNight(dir);
    for (const id of ['night-unknown', '../../x', '../night-known']) {
      const { io, err } = captureIo(dir);
      assert.equal(await main(['report', id], io), 1);
      assert.ok(err.join('\n').includes(`no night named ${id}`));
    }
    await assert.rejects(access(join(dir, 'runs', 'night-known', 'morning-report.md')));
    await assert.rejects(access(join(dir, 'runs', 'night-unknown')));
  });
});

test('a known night id writes its morning report', async () => {
  await withTempDir(async (dir) => {
    await seedNight(dir);
    const { io, out } = captureIo(dir);
    assert.equal(await main(['report', 'night-known'], io), 0);
    assert.ok(out.some((line) => line.endsWith(join('runs', 'night-known', 'morning-report.html'))));
    await access(join(dir, 'runs', 'night-known', 'morning-report.md'));
  });
});

test('an existing sonar-project.properties on the night branch is not overwritten', async () => {
  const existing = 'sonar.projectKey=mine\n';
  const writes: string[] = [];
  const out: string[] = [];
  const exec: Exec = async (command) => {
    const args = command.slice(1);
    const path = args.find((arg) => arg.startsWith('repos/')) ?? '';
    if (args.includes('PUT')) {
      writes.push(path);
      return ok('{}');
    }
    if (path === 'repos/owner/zamu') return ok(JSON.stringify({ default_branch: 'main' }));
    if (path === 'repos/owner/zamu/git/ref/heads/night-shift') return ok('{}');
    if (path === 'repos/owner/zamu/contents/sonar-project.properties?ref=night-shift') {
      return ok(JSON.stringify({ sha: 'sha-sonar', content: Buffer.from(existing).toString('base64') }));
    }
    if (path.startsWith('repos/owner/zamu/contents/')) return notFound();
    throw new Error(`unexpected call ${args.join(' ')}`);
  };
  await initTarget({ config: configFor(), cwd: '.', exec, yes: true, out: (line) => out.push(line) });
  assert.deepEqual(writes, ['repos/owner/zamu/contents/.github/workflows/zamu-gate.yml']);
  assert.ok(out.includes('sonar-project.properties kept (already on night-shift, not overwritten)'));
});

test('the taskkill that killTree starts is an absolute System32 path', () => {
  assert.equal(taskkillPath({ SystemRoot: 'D:\\WinRoot' }), 'D:\\WinRoot\\System32\\taskkill.exe');
  assert.equal(taskkillPath({}), 'C:\\Windows\\System32\\taskkill.exe');
  assert.ok(win32.isAbsolute(taskkillPath({})));
});
