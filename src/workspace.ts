import { createHash } from 'node:crypto';
import { access, mkdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Exec } from './exec.ts';
import { dropEnv, SECRET_ENV } from './env.ts';

export interface RepoRef {
  /** Clone URL, for example https://github.com/owner/name.git. */
  url: string;
}

export interface WorkspaceOptions {
  exec: Exec;
  dir: string;
  repo: RepoRef;
  nightBranch: string;
}

export type ChangeStatus = 'added' | 'modified' | 'deleted';

export interface FileChange {
  path: string;
  added: number;
  removed: number;
  status: ChangeStatus;
}

export interface Workspace {
  ensure(): Promise<void>;
  startBranch(branch: string): Promise<void>;
  keepBranch(branch: string): Promise<boolean>;
  changes(): Promise<FileChange[]>;
  diff(maxChars: number): Promise<string>;
  // Stages and commits only the given paths; a clean set of paths returns HEAD.
  commit(message: string, paths: readonly string[]): Promise<string>;
  // A digest of the given paths: their diff against the night branch and their file contents.
  snapshot(paths: readonly string[]): Promise<string>;
  push(branch: string): Promise<void>;
  syncNight(): Promise<string>;
  discard(): Promise<void>;
}

interface GitOptions {
  cwd?: string;
  env?: Readonly<Record<string, string | undefined>>;
}

const CREW_ENV = {
  GIT_AUTHOR_NAME: 'Zamu Night Crew',
  GIT_AUTHOR_EMAIL: 'zamu@night-crew.invalid',
  GIT_COMMITTER_NAME: 'Zamu Night Crew',
  GIT_COMMITTER_EMAIL: 'zamu@night-crew.invalid',
};

const NEVER_PUSHED = ['main', 'master'];

function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line !== '');
}

function count(value: string | undefined): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function statusOf(code: string): ChangeStatus {
  if (code === 'A') return 'added';
  if (code === 'D') return 'deleted';
  return 'modified';
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function lineCount(path: string): Promise<number> {
  const text = await readFile(path, 'utf8');
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

export function createWorkspace(options: WorkspaceOptions): Workspace {
  const { exec, dir, repo, nightBranch } = options;
  const nightRef = `origin/${nightBranch}`;

  async function git(args: string[], opts: GitOptions = {}): Promise<string> {
    const result = await exec(['git', ...args], { cwd: opts.cwd ?? dir, env: opts.env });
    if (result.code !== 0) {
      throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || `exit ${result.code}`}`);
    }
    return result.stdout;
  }

  async function originDefault(): Promise<string | undefined> {
    const result = await exec(
      ['git', 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
      { cwd: dir },
    );
    if (result.code !== 0) return undefined;
    return result.stdout.trim().replace(/^origin\//, '');
  }

  async function assertNightOnOrigin(): Promise<void> {
    const result = await exec(
      ['git', 'ls-remote', '--exit-code', '--heads', 'origin', nightBranch],
      { cwd: dir },
    );
    if (result.code === 2) {
      throw new Error(`branch ${nightBranch} does not exist on origin`);
    }
    if (result.code !== 0) {
      throw new Error(`git ls-remote failed: ${result.stderr.trim() || `exit ${result.code}`}`);
    }
  }

  // The remote's default branch, from its HEAD. The night branch must never be it: Zamu would merge into it.
  async function assertNightNotDefault(): Promise<void> {
    const result = await exec(['git', 'ls-remote', '--symref', 'origin', 'HEAD'], { cwd: dir });
    if (result.code !== 0) {
      throw new Error(`git ls-remote failed: ${result.stderr.trim() || `exit ${result.code}`}`);
    }
    const branch = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(result.stdout)?.[1];
    if (branch === undefined) throw new Error('origin names no default branch');
    if (branch === nightBranch) {
      throw new Error(`refusing to use ${nightBranch} as the night branch: it is the default branch`);
    }
  }

  async function clone(): Promise<void> {
    await mkdir(dirname(dir), { recursive: true });
    await git(['-c', 'core.autocrlf=false', 'clone', repo.url, basename(dir)], {
      cwd: dirname(dir),
    });
  }

  async function ensure(): Promise<void> {
    if (!(await exists(join(dir, '.git')))) await clone();
    await git(['config', 'core.autocrlf', 'false']);
    const origin = (await git(['remote', 'get-url', 'origin'])).trim();
    if (origin !== repo.url) {
      throw new Error(`working copy at ${dir} has origin ${origin}, expected ${repo.url}`);
    }
    await assertNightOnOrigin();
    await assertNightNotDefault();
    await git(['fetch', '--prune', 'origin']);
  }

  async function startBranch(branch: string): Promise<void> {
    await git(['fetch', '--prune', 'origin']);
    await git(['checkout', '-f', '-B', branch, nightRef]);
    await git(['clean', '-fd']);
  }

  async function keepBranch(branch: string): Promise<boolean> {
    const head = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    return head === branch;
  }

  async function changes(): Promise<FileChange[]> {
    const found = new Map<string, FileChange>();
    for (const line of lines(await git(['diff', '--no-renames', '--numstat', nightRef]))) {
      const [added, removed, path = ''] = line.split('\t');
      found.set(path, { path, added: count(added), removed: count(removed), status: 'modified' });
    }
    for (const line of lines(await git(['diff', '--no-renames', '--name-status', nightRef]))) {
      const [code = '', path = ''] = line.split('\t');
      const change = found.get(path);
      if (change) change.status = statusOf(code);
    }
    for (const path of lines(await git(['ls-files', '--others', '--exclude-standard']))) {
      const added = await lineCount(join(dir, path));
      found.set(path, { path, added, removed: 0, status: 'added' });
    }
    return [...found.values()];
  }

  async function diff(maxChars: number): Promise<string> {
    const untracked = lines(await git(['ls-files', '--others', '--exclude-standard']));
    if (untracked.length > 0) await git(['add', '--intent-to-add', '--', ...untracked]);
    const text = await git(['diff', '--no-renames', nightRef]);
    if (text.length <= maxChars) return text;
    return `${text.slice(0, maxChars)}\n... (diff truncated at ${maxChars} characters)`;
  }

  async function snapshot(paths: readonly string[]): Promise<string> {
    const hash = createHash('sha256');
    hash.update(await git(['diff', '--no-renames', nightRef, '--', ...paths]));
    for (const path of [...paths].sort((a, b) => a.localeCompare(b))) {
      const content = await readFile(join(dir, path)).catch(() => undefined);
      const digest = content === undefined ? 'missing' : createHash('sha256').update(content).digest('hex');
      hash.update(`${path}\n${digest}\n`);
    }
    return hash.digest('hex');
  }

  // Stages only the checked paths, so files the checks left behind are not committed.
  async function commit(message: string, paths: readonly string[]): Promise<string> {
    if ((await git(['status', '--porcelain', '--', ...paths])).trim() !== '') {
      await git(['add', '--', ...paths]);
      await git(['commit', '-m', message], { env: { ...dropEnv(process.env, SECRET_ENV), ...CREW_ENV } });
    }
    return (await git(['rev-parse', 'HEAD'])).trim();
  }

  async function push(branch: string): Promise<void> {
    const protectedNames: (string | undefined)[] = [
      nightBranch,
      await originDefault(),
      ...NEVER_PUSHED,
    ];
    if (protectedNames.includes(branch)) {
      throw new Error(`refusing to push ${branch}: it is a protected branch`);
    }
    await git(['push', '--force-with-lease', 'origin', branch]);
  }

  async function syncNight(): Promise<string> {
    await git(['fetch', '--prune', 'origin']);
    return (await git(['rev-parse', nightRef])).trim();
  }

  // Drops every change in the working copy that is not committed, and the files nobody tracks.
  async function discard(): Promise<void> {
    await git(['checkout', '-f', 'HEAD']);
    await git(['clean', '-fd']);
  }

  return { ensure, startBranch, keepBranch, changes, diff, snapshot, commit, push, syncNight, discard };
}
