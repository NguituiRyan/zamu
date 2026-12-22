import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ZamuConfig } from '../src/config.ts';
import type { Exec, ExecResult } from '../src/exec.ts';
import { gateWorkflow, initTarget, sonarPropertiesFromConfig } from '../src/init-target.ts';

interface Repo {
  nightExists: boolean;
  files: Record<string, string>;
  writes: { path: string; text: string; branch: string; sha?: string }[];
  refs: { ref: string; sha: string }[];
}

function ok(stdout = ''): ExecResult {
  return { code: 0, stdout, stderr: '', timedOut: false };
}

function fail(stderr: string): ExecResult {
  return { code: 1, stdout: '', stderr, timedOut: false };
}

function field(args: string[], name: string): string | undefined {
  return args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
}

// A fake gh that answers the calls init-target makes, and records every write.
function fakeGitHub(repo: Repo, defaultBranch = 'main'): { exec: Exec; calls: string[][] } {
  const calls: string[][] = [];
  const exec: Exec = async (command) => {
    calls.push(command);
    const args = command.slice(1);
    const path = args.find((arg) => arg.startsWith('repos/')) ?? '';
    if (path === 'repos/owner/zamu') return ok(JSON.stringify({ default_branch: defaultBranch }));
    if (path === `repos/owner/zamu/git/ref/heads/${defaultBranch}`) return ok(JSON.stringify({ object: { sha: 'head1' } }));
    if (path.startsWith('repos/owner/zamu/git/ref/heads/')) {
      return repo.nightExists ? ok('{}') : fail('gh: Not Found (HTTP 404)');
    }
    if (path === 'repos/owner/zamu/git/refs') {
      repo.refs.push({ ref: field(args, 'ref') ?? '', sha: field(args, 'sha') ?? '' });
      repo.nightExists = true;
      return ok('{}');
    }
    if (path.startsWith('repos/owner/zamu/contents/')) return contents(repo, args, path);
    return fail(`unexpected call ${args.join(' ')}`);
  };
  return { exec, calls };
}

function contents(repo: Repo, args: string[], path: string): ExecResult {
  const filePath = path.slice('repos/owner/zamu/contents/'.length).split('?')[0] ?? '';
  if (args[1] === '-X') {
    const text = Buffer.from(field(args, 'content') ?? '', 'base64').toString('utf8');
    repo.writes.push({ path: filePath, text, branch: field(args, 'branch') ?? '', sha: field(args, 'sha') });
    repo.files[filePath] = text;
    return ok('{}');
  }
  const text = repo.files[filePath];
  if (text === undefined) return fail('gh: Not Found (HTTP 404)');
  return ok(JSON.stringify({ sha: `sha-${filePath}`, content: Buffer.from(text).toString('base64') }));
}

function newRepo(overrides: Partial<Repo> = {}): Repo {
  return { nightExists: false, files: {}, writes: [], refs: [], ...overrides };
}

function configFor(nightBranch = 'night-shift'): ZamuConfig {
  return {
    target: { repo: 'owner/zamu', nightBranch, workspace: '.zamu/workspace', install: [], checks: [] },
    sonar: { host: 'https://sonarcloud.io', organization: 'acme', projectKey: 'acme_zamu' },
    shift: { hours: 7, maxUsd: 5, patrolMinutes: 10, maxAttempts: 2 },
    limits: { maxFiles: 3, maxChangedLines: 120, handsOff: [] },
    tirion: { command: 'tirion', model: 'claude-haiku-5-5', providerProfile: 'anthropic', timeoutSeconds: 900 },
    agents: { model: 'anthropic:claude-haiku-5-5' },
  };
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-init-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('without --yes it prints the plan and makes no gh call', async () => {
  const repo = newRepo();
  const { exec, calls } = fakeGitHub(repo);
  const out: string[] = [];
  await initTarget({ config: configFor(), cwd: '.', exec, yes: false, out: (line) => out.push(line) });
  assert.equal(calls.length, 0);
  assert.ok(out.some((line) => line.includes('would create night-shift')));
  assert.ok(out.some((line) => line.includes('--yes')));
});

test('with --yes it creates the night branch from the default head and writes both files', async () => {
  const repo = newRepo();
  const { exec } = fakeGitHub(repo);
  const out: string[] = [];
  await initTarget({ config: configFor(), cwd: '.', exec, yes: true, out: (line) => out.push(line) });
  assert.deepEqual(repo.refs, [{ ref: 'refs/heads/night-shift', sha: 'head1' }]);
  assert.deepEqual(
    repo.writes.map((write) => [write.path, write.branch]),
    [
      ['.github/workflows/zamu-gate.yml', 'night-shift'],
      ['sonar-project.properties', 'night-shift'],
    ],
  );
  assert.match(repo.files['.github/workflows/zamu-gate.yml'] ?? '', /branches: \[night-shift\]/);
  assert.equal(
    repo.files['sonar-project.properties'],
    'sonar.projectKey=acme_zamu\nsonar.sources=.\nsonar.exclusions=node_modules\n',
  );
  assert.ok(out.includes('gh secret set SONAR_TOKEN --repo owner/zamu'));
  assert.ok(out.includes('gh variable set SONAR_ORG --repo owner/zamu'));
});

test('an existing night branch is kept, and no ref is created', async () => {
  const repo = newRepo({ nightExists: true });
  const { exec } = fakeGitHub(repo);
  const out: string[] = [];
  await initTarget({ config: configFor(), cwd: '.', exec, yes: true, out: (line) => out.push(line) });
  assert.equal(repo.refs.length, 0);
  assert.ok(out.some((line) => line.includes('kept')));
});

test('a file already holding the same text is left alone', async () => {
  const sonarText = sonarPropertiesFromConfig('acme_zamu');
  const repo = newRepo({ nightExists: true, files: { 'sonar-project.properties': sonarText } });
  const { exec } = fakeGitHub(repo);
  const out: string[] = [];
  await initTarget({ config: configFor(), cwd: '.', exec, yes: true, out: (line) => out.push(line) });
  assert.deepEqual(
    repo.writes.map((write) => write.path),
    ['.github/workflows/zamu-gate.yml'],
  );
  assert.ok(out.includes('sonar-project.properties left alone (same text)'));
});

test('a file with different text is updated with its blob sha', async () => {
  const repo = newRepo({ nightExists: true, files: { 'sonar-project.properties': 'old\n' } });
  const { exec } = fakeGitHub(repo);
  await initTarget({ config: configFor(), cwd: '.', exec, yes: true, out: () => {} });
  const sonar = repo.writes.find((write) => write.path === 'sonar-project.properties');
  assert.equal(sonar?.sha, 'sha-sonar-project.properties');
  assert.match(repo.files['sonar-project.properties'] ?? '', /sonar.projectKey=acme_zamu/);
});

test('the workflow trigger follows the configured night branch', async () => {
  const repo = newRepo();
  const { exec } = fakeGitHub(repo);
  await initTarget({ config: configFor('nightly/zamu'), cwd: '.', exec, yes: true, out: () => {} });
  assert.deepEqual(repo.refs, [{ ref: 'refs/heads/nightly/zamu', sha: 'head1' }]);
  assert.match(repo.files['.github/workflows/zamu-gate.yml'] ?? '', /branches: \[nightly\/zamu\]/);
});

test('it refuses when the night branch is the default branch and writes nothing', async () => {
  const repo = newRepo();
  const { exec } = fakeGitHub(repo);
  await assert.rejects(
    initTarget({ config: configFor('main'), cwd: '.', exec, yes: true, out: () => {} }),
    /default branch/,
  );
  assert.equal(repo.refs.length, 0);
  assert.equal(repo.writes.length, 0);
});

test('a gh failure other than not-found stops the run with gh\'s message', async () => {
  const exec: Exec = async () => fail('HTTP 500: boom');
  await assert.rejects(
    initTarget({ config: configFor(), cwd: '.', exec, yes: true, out: () => {} }),
    /gh api repos\/owner\/zamu failed: HTTP 500: boom/,
  );
});

test('a ref lookup failure that is not a 404 is an error', async () => {
  const repo = newRepo();
  const base = fakeGitHub(repo).exec;
  const exec: Exec = async (command) =>
    command.includes('repos/owner/zamu/git/ref/heads/night-shift') ? fail('HTTP 503: busy') : base(command, { cwd: '.' });
  await assert.rejects(
    initTarget({ config: configFor(), cwd: '.', exec, yes: true, out: () => {} }),
    /HTTP 503: busy/,
  );
});

test('a gh failure with no stderr reports the exit code', async () => {
  const exec: Exec = async () => ({ code: 7, stdout: '', stderr: '', timedOut: false });
  await assert.rejects(
    initTarget({ config: configFor(), cwd: '.', exec, yes: true, out: () => {} }),
    /exit 7/,
  );
});

test('--sonar-properties takes the file from disk instead of generating it', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'mine.properties'), 'sonar.projectKey=mine\n', 'utf8');
    const repo = newRepo();
    const { exec } = fakeGitHub(repo);
    const out: string[] = [];
    await initTarget({
      config: configFor(),
      cwd: dir,
      exec,
      yes: true,
      sonarPropertiesPath: 'mine.properties',
      out: (line) => out.push(line),
    });
    assert.equal(repo.files['sonar-project.properties'], 'sonar.projectKey=mine\n');
    assert.ok(out.includes('sonar-project.properties added'));
  });
});

test('gateWorkflow replaces only the night-shift trigger', () => {
  const template = 'on:\n  push:\n    branches: [night-shift]\n  other: [night-shift]\n';
  assert.equal(gateWorkflow(template, 'x'), 'on:\n  push:\n    branches: [x]\n  other: [night-shift]\n');
});
