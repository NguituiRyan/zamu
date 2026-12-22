import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run as runProcess } from '../src/exec.ts';
import type { Paths } from './stand-ins.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
export const TARGET_FILE = join(HERE, 'target.json');
/** The practice night's length in hours (15 minutes). The plug test waits for it, so both read it from here. */
export const PRACTICE_HOURS = 0.25;

const IDENTITY: Record<string, string> = {
  GIT_AUTHOR_NAME: 'Rehearsal',
  GIT_AUTHOR_EMAIL: 'rehearsal@example.test',
  GIT_COMMITTER_NAME: 'Rehearsal',
  GIT_COMMITTER_EMAIL: 'rehearsal@example.test',
};

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false,
  );
}

async function git(cwd: string, args: string[]): Promise<void> {
  const result = await runProcess(['git', ...args], { cwd, env: { ...process.env, ...IDENTITY } });
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || `exit ${result.code}`}`);
}

async function writeTree(dir: string, target: Record<string, string[]>): Promise<void> {
  for (const [path, lines] of Object.entries(target)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), lines.join('\n'));
  }
}

/** The checks are the target's test files, each run on its own with node --test. */
function configFor(paths: Paths, target: Record<string, string[]>): Record<string, unknown> {
  const checks = Object.keys(target)
    .filter((path) => path.startsWith('test/'))
    .sort()
    .map((path) => ['node', '--test', path]);
  return {
    target: { repo: paths.repo, nightBranch: 'night-shift', workspace: 'workspace', install: [], checks },
    sonar: { host: 'https://sonarcloud.io', organization: 'rehearsal', projectKey: paths.projectKey },
    shift: { hours: PRACTICE_HOURS, maxUsd: 5, patrolMinutes: 0.25, maxAttempts: 2 },
    limits: { maxFiles: 3, maxChangedLines: 120, handsOff: [] },
    tirion: { command: process.execPath, model: 'claude-haiku-5-5', providerProfile: 'anthropic', timeoutSeconds: 900 },
    agents: { model: 'anthropic:claude-haiku-5-5' },
  };
}

/** Builds the target repo, its bare copy that plays GitHub, and the config. Runs once per folder. */
export async function ensureRehearsal(paths: Paths): Promise<void> {
  if (await exists(join(paths.root, 'zamu.config.json'))) return;
  await rm(join(paths.root, 'remote'), { recursive: true, force: true });
  await rm(join(paths.root, 'target-src'), { recursive: true, force: true });
  const target = JSON.parse(await readFile(TARGET_FILE, 'utf8')) as Record<string, string[]>;
  const source = join(paths.root, 'target-src');
  await writeTree(source, target);
  await git(source, ['init', '-b', 'main']);
  await git(source, ['add', '-A']);
  await git(source, ['commit', '-m', 'Rehearsal target']);
  await mkdir(dirname(paths.bare), { recursive: true });
  await git(paths.root, ['clone', '--bare', source, paths.bare]);
  await git(paths.root, ['--git-dir', paths.bare, 'branch', 'night-shift', 'main']);
  await writeFile(join(paths.root, 'zamu.config.json'), `${JSON.stringify(configFor(paths, target), null, 2)}\n`);
}
