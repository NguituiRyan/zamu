import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/exec.ts';
import { createWorkspace } from '../src/workspace.ts';
import type { Workspace } from '../src/workspace.ts';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

interface Fixture {
  root: string;
  bare: string;
  seed: string;
  dir: string;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await run(['git', ...args], { cwd, env: { ...process.env, ...IDENTITY } });
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function withFixture(body: (fixture: Fixture) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'zamu-workspace-'));
  try {
    const bare = join(root, 'remote.git');
    const seed = join(root, 'seed');
    // The remote's default branch is main, so the night branch is never the default one.
    await git(root, ['init', '--bare', '-q', '-b', 'main', bare]);
    await git(root, ['init', '-q', '-b', 'main', seed]);
    await writeFile(join(seed, 'README.md'), 'line one\nline two\n');
    await writeFile(join(seed, 'old.txt'), 'old\n');
    await writeFile(join(seed, '.gitignore'), 'node_modules/\n');
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-q', '-m', 'seed']);
    await git(seed, ['remote', 'add', 'origin', bare]);
    await git(seed, ['push', '-q', 'origin', 'main']);
    await git(seed, ['push', '-q', 'origin', 'main:night-shift']);
    await body({ root, bare, seed, dir: join(root, 'work') });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function workspaceFor(fixture: Fixture, nightBranch = 'night-shift'): Workspace {
  return createWorkspace({
    exec: run,
    dir: fixture.dir,
    repo: { url: fixture.bare },
    nightBranch,
  });
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

function setEnv(values: Record<string, string>): () => void {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

test('ensure clones the repository and keeps LF line endings in the clone', async () => {
  await withFixture(async (fixture) => {
    const restore = setEnv({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.autocrlf',
      GIT_CONFIG_VALUE_0: 'true',
    });
    try {
      await workspaceFor(fixture).ensure();
    } finally {
      restore();
    }
    const readme = await readFile(join(fixture.dir, 'README.md'), 'utf8');
    assert.equal(readme.includes('\r'), false);
    assert.equal(await git(fixture.dir, ['config', '--get', 'core.autocrlf']), 'false');
  });
});

test('ensure refuses a working copy whose origin is another repository', async () => {
  await withFixture(async (fixture) => {
    await workspaceFor(fixture).ensure();
    const other = createWorkspace({
      exec: run,
      dir: fixture.dir,
      repo: { url: join(fixture.root, 'elsewhere.git') },
      nightBranch: 'night-shift',
    });
    await assert.rejects(other.ensure(), /has origin/);
  });
});

test('ensure refuses when the night branch is missing on origin', async () => {
  await withFixture(async (fixture) => {
    await assert.rejects(workspaceFor(fixture, 'nope').ensure(), /does not exist on origin/);
  });
});

test('startBranch cuts the ticket branch from origin and removes untracked files but keeps ignored ones', async () => {
  await withFixture(async (fixture) => {
    const workspace = workspaceFor(fixture);
    await workspace.ensure();
    await mkdir(join(fixture.dir, 'node_modules'), { recursive: true });
    await writeFile(join(fixture.dir, 'node_modules', 'dep.js'), 'x\n');
    await writeFile(join(fixture.dir, 'junk.txt'), 'junk\n');
    await workspace.startBranch('ticket-1');
    assert.equal(await exists(join(fixture.dir, 'junk.txt')), false);
    assert.equal(await exists(join(fixture.dir, 'node_modules', 'dep.js')), true);
    assert.equal(await git(fixture.dir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'ticket-1');
  });
});

test('keepBranch reports whether HEAD is on the given branch', async () => {
  await withFixture(async (fixture) => {
    const workspace = workspaceFor(fixture);
    await workspace.ensure();
    await workspace.startBranch('ticket-1');
    assert.equal(await workspace.keepBranch('ticket-1'), true);
    assert.equal(await workspace.keepBranch('other'), false);
  });
});

test('changes lists committed and uncommitted changes against the night branch', async () => {
  await withFixture(async (fixture) => {
    const workspace = workspaceFor(fixture);
    await workspace.ensure();
    await workspace.startBranch('ticket-1');
    await writeFile(join(fixture.dir, 'README.md'), 'changed\n');
    await workspace.commit('fix readme', ['README.md']);
    await writeFile(join(fixture.dir, 'new.txt'), 'fresh\n');
    await rm(join(fixture.dir, 'old.txt'));
    const changes = await workspace.changes();
    changes.sort((a, b) => a.path.localeCompare(b.path));
    assert.deepEqual(changes, [
      { path: 'new.txt', added: 1, removed: 0, status: 'added' },
      { path: 'old.txt', added: 0, removed: 1, status: 'deleted' },
      { path: 'README.md', added: 1, removed: 2, status: 'modified' },
    ]);
  });
});

test('diff returns the change text including untracked files, and truncates to maxChars', async () => {
  await withFixture(async (fixture) => {
    const workspace = workspaceFor(fixture);
    await workspace.ensure();
    await workspace.startBranch('ticket-1');
    await writeFile(join(fixture.dir, 'README.md'), 'changed\n');
    await writeFile(join(fixture.dir, 'new.txt'), 'fresh\n');
    const text = await workspace.diff(100000);
    assert.match(text, /\+changed/);
    assert.match(text, /-line one/);
    assert.match(text, /\+\+\+ b\/new\.txt/);
    const short = await workspace.diff(20);
    assert.equal(short.startsWith(text.slice(0, 20)), true);
    assert.match(short, /truncated/);
  });
});

test('commit records the changes as the crew and returns the new sha; a clean tree returns HEAD', async () => {
  await withFixture(async (fixture) => {
    const workspace = workspaceFor(fixture);
    await workspace.ensure();
    await workspace.startBranch('ticket-1');
    await writeFile(join(fixture.dir, 'README.md'), 'changed\n');
    const sha = await workspace.commit('fix readme', ['README.md']);
    assert.equal(sha, await git(fixture.dir, ['rev-parse', 'HEAD']));
    assert.equal(
      await git(fixture.dir, ['log', '-1', '--format=%an <%ae>']),
      'Zamu Night Crew <zamu@night-crew.invalid>',
    );
    assert.equal(await workspace.commit('nothing new', ['README.md']), sha);
  });
});

test('push publishes the ticket branch and refuses the night and default branches', async () => {
  await withFixture(async (fixture) => {
    const workspace = workspaceFor(fixture);
    await workspace.ensure();
    await workspace.startBranch('ticket-1');
    await writeFile(join(fixture.dir, 'README.md'), 'changed\n');
    const sha = await workspace.commit('fix readme', ['README.md']);
    await workspace.push('ticket-1');
    assert.equal(await git(fixture.bare, ['rev-parse', '--verify', 'refs/heads/ticket-1']), sha);
    await assert.rejects(workspace.push('night-shift'), /protected branch/);
    await assert.rejects(workspace.push('main'), /protected branch/);
  });
});

test('syncNight returns the sha of the night branch on origin', async () => {
  await withFixture(async (fixture) => {
    const workspace = workspaceFor(fixture);
    await workspace.ensure();
    assert.equal(await workspace.syncNight(), await git(fixture.seed, ['rev-parse', 'HEAD']));
  });
});
