import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main, type CliIo } from '../src/cli.ts';
import type { ZamuConfig } from '../src/config.ts';
import { checkScope } from '../src/guard.ts';
import { createNightLog } from '../src/night-log.ts';
import { run } from '../src/exec.ts';
import { slug } from '../src/crew/plan.ts';
import { targetOf } from '../src/report.ts';
import { createSonar, type SonarFetch } from '../src/sonar.ts';
import { stripTrailing, trimEdgeDashes } from '../src/text.ts';

const SECRETS = { ANTHROPIC_API_KEY: 'anthropic-test-key-1234', SONAR_TOKEN: 'sonar-test-token-5678' };
const GOOD_CONFIG = { target: { repo: 'owner/zamu' }, sonar: { organization: 'acme', projectKey: 'acme_zamu' } };

async function withTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-findings-'));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function captureIo(cwd: string, env: Record<string, string>): { io: CliIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { cwd, env, out: (line) => out.push(line), err: (line) => err.push(line) }, out, err };
}

test('--config outside the current folder is refused before any file is read', async () => {
  await withTempDir(async (dir) => {
    const { io, err } = captureIo(dir, SECRETS);
    assert.equal(await main(['start', '--config', join(dir, '..', 'elsewhere.json')], io), 1);
    assert.match(err.join('\n'), /--config must be a \.json file inside/);
  });
});

test('--config that is not a .json file is refused', async () => {
  await withTempDir(async (dir) => {
    const { io, err } = captureIo(dir, SECRETS);
    assert.equal(await main(['doctor', '--config', 'zamu.config.yaml'], io), 1);
    assert.match(err.join('\n'), /--config must be a \.json file inside/);
  });
});

test('a --config inside the current folder is accepted', async () => {
  await withTempDir(async (dir) => {
    const { io, err } = captureIo(dir, SECRETS);
    assert.equal(await main(['start', '--config', 'missing.json'], io), 1);
    assert.doesNotMatch(err.join('\n'), /--config must be/);
  });
});

test('a night id that is not a folder in runs/ is refused and no runs folder is created', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'zamu.config.json'), JSON.stringify(GOOD_CONFIG));
    const { io, err } = captureIo(dir, SECRETS);
    assert.equal(await main(['report', '../escape'], io), 1);
    assert.equal(await main(['report', 'run-1'], io), 1);
    assert.match(err.join('\n'), /no night named run-1/);
    await assert.rejects(access(join(dir, 'runs')));
  });
});

test('a valid night id passes the edge check and is looked up in runs/', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'zamu.config.json'), JSON.stringify(GOOD_CONFIG));
    const { io, err } = captureIo(dir, SECRETS);
    assert.equal(await main(['report', 'night-20250101-0000'], io), 1);
    assert.match(err.join('\n'), /no night named night-20250101-0000/);
  });
});

test('run rejects a command that is not on PATH with a clear message', async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(run(['zamu-no-such-program-xyz'], { cwd: dir }), /was not found on PATH/);
  });
});

test('run starts npm and npx by their absolute path in a temporary folder', async () => {
  await withTempDir(async (dir) => {
    const npm = await run(['npm', '--version'], { cwd: dir });
    assert.equal(npm.code, 0, npm.stderr);
    assert.match(npm.stdout.trim(), /^\d+\.\d+\.\d+/);
    const npx = await run(['npx', '--version'], { cwd: dir });
    assert.equal(npx.code, 0, npx.stderr);
    assert.match(npx.stdout.trim(), /^\d+\.\d+\.\d+/);
  });
});

test('the test-file pattern still classifies test files the same way', () => {
  const limits = { maxFiles: 3, maxChangedLines: 120, handsOff: [] };
  for (const path of ['test/a.test.ts', 'src/__tests__/b.ts', 'src/tests/c.js', 'x.spec.mjs']) {
    const check = checkScope({
      changes: [{ path, added: 0, removed: 2, status: 'modified' }],
      diff: '',
      ticket: { file: path },
      limits,
    });
    assert.ok(check.reasons.some((reason) => reason.includes('removes more test lines')), path);
  }
  const plain = checkScope({
    changes: [{ path: 'src/contest.ts', added: 0, removed: 2, status: 'modified' }],
    diff: '',
    ticket: { file: 'src/contest.ts' },
    limits,
  });
  assert.equal(plain.ok, true);
});

test('slug keeps its result and trims dashes at both ends', () => {
  assert.equal(slug('  --Hello, World!! -- '), 'hello-world');
  assert.equal(slug('src/crew/plan.ts'), 'src-crew-plan-ts');
  assert.equal(slug('---'), '');
});

test('stripTrailing and trimEdgeDashes remove only the edge characters', () => {
  assert.equal(stripTrailing('https://x.io///', '/'), 'https://x.io');
  assert.equal(stripTrailing('a/b', '/'), 'a/b');
  assert.equal(trimEdgeDashes('--a-b--'), 'a-b');
  assert.equal(trimEdgeDashes('a'), 'a');
});

test('targetOf strips trailing slashes from the Sonar host', () => {
  const config = {
    target: { repo: 'owner/zamu', nightBranch: 'night-shift' },
    sonar: { host: 'https://sonarcloud.io//', organization: '', projectKey: 'k' },
  } as unknown as ZamuConfig;
  assert.equal(targetOf(config).sonarUrl, 'https://sonarcloud.io/dashboard?id=k');
});

test('createSonar requests the host without trailing slashes', async () => {
  const urls: string[] = [];
  const fetch: SonarFetch = async (url) => {
    urls.push(url);
    return { status: 200, json: async () => ({ issues: [], paging: { total: 0 } }) };
  };
  const sonar = createSonar({ host: 'https://sonar.example//', token: 't', projectKey: 'k', fetch, sleep: async () => {} });
  await sonar.openIssues();
  assert.ok(urls[0]?.startsWith('https://sonar.example/api/issues/search?'), urls[0]);
});

test('the night log writes a multi-line message on one line with single spaces', async () => {
  await withTempDir(async (dir) => {
    const log = createNightLog({ dir, clock: () => new Date(2025, 0, 1, 12, 0, 0) });
    await log.write('zamu', '  first line \r\n\n   second\n  third  ');
    const line = (await readFile(join(dir, 'night-shift.log'), 'utf8')).trimEnd();
    assert.ok(line.endsWith('| zamu      | first line second third'), line);
  });
});
