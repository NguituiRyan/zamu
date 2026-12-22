import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { ModelProvider } from '@future-agi/omega-core';
import type { Env, ZamuConfig } from './config.ts';
import { createCrew } from './crew/agents.ts';
import type { AttemptDeps, CoverageRun } from './crew/ticket-workflow.ts';
import { createGitHub } from './github.ts';
import { run as runProcess, type Exec, type ExecResult } from './exec.ts';
import { dropEnv, pickEnv, SECRET_ENV, TARGET_ENV } from './env.ts';
import { hideSecrets } from './redact.ts';
import { DEFAULT_LESSONS_PATH, createLessons } from './lessons.ts';
import { morningBody, morningTitle } from './morning.ts';
import { reportNight, targetOf } from './report.ts';
import { createFundi } from './tirion.ts';
import { processAlive } from './shift-lock.ts';
import type { ShiftDeps } from './shift.ts';
import { createSonar, type SonarFetch, type SonarResponse } from './sonar.ts';
import { createWorkspace } from './workspace.ts';

export const GIT_TIMEOUT_MS = 10 * 60_000;
// An install (npm ci and the like) gets its own, longer limit than git's.
export const INSTALL_TIMEOUT_MS = 45 * 60_000;
export const CHECK_TIMEOUT_MS = 30 * 60_000;
export const SONAR_TIMEOUT_MS = 60_000;
export const GATE_TIMEOUT_MS = 45 * 60_000;
export const GATE_POLL_MS = 30_000;
export const DIFF_CHARS = 60_000;

export type Clock = () => Date;
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface WireInput {
  config: ZamuConfig;
  env: Env;
  cwd: string;
  nightId: string;
  out: (line: string) => void;
  stop?: AbortSignal;
  exec?: Exec;
  transport?: typeof fetch;
  clock?: Clock;
  sleep?: Sleep;
  // Test and rehearsal seams: a model provider in place of the configured one, and arguments placed before
  // Tirion's own, such as a script to run with node. Absent, the real model and the real Tirion are used.
  provider?: ModelProvider;
  launchPrefix?: string[];
  // Clone address of the target: the GitHub URL when absent, a local bare repository in the rehearsal.
  repoUrl?: string;
}

export interface Wired {
  deps: ShiftDeps;
  // Makes the working copy ready: clone or fetch, then the install commands.
  prepare: () => Promise<void>;
}

// Gives a command a timeout when its caller did not set one, so nothing can hang all night.
export function withDefaultTimeout(exec: Exec, timeoutMs: number): Exec {
  return (command, options) => exec(command, { ...options, timeoutMs: options.timeoutMs ?? timeoutMs });
}

// Replaces the known secrets in what every command prints, and in any error it throws, before a reason is built.
export function redactingExec(exec: Exec, secrets: readonly string[]): Exec {
  return async (command, options) => {
    try {
      const result = await exec(command, options);
      return { ...result, stdout: hideSecrets(result.stdout, secrets), stderr: hideSecrets(result.stderr, secrets) };
    } catch (error) {
      throw new Error(hideSecrets(error instanceof Error ? error.message : String(error), secrets));
    }
  };
}

// git and gh get Zamu's environment without the secrets Zamu's own calls need.
export function gitExec(exec: Exec, env: Env): Exec {
  return (command, options) => exec(command, { ...options, env: options.env ?? dropEnv(env, SECRET_ENV) });
}

// install, check and coverage commands run code from the target, so they get only the allowed variables.
export function targetExec(exec: Exec, env: Env): Exec {
  return (command, options) => exec(command, { ...options, env: options.env ?? pickEnv(env, TARGET_ENV) });
}

// The SonarQube fetch aborts after the given time, and also when the caller's signal aborts.
export function sonarFetch(transport: typeof fetch = fetch, timeoutMs = SONAR_TIMEOUT_MS): SonarFetch {
  return async (url, init) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
    const response = await transport(url, { headers: init.headers, signal });
    const answer: SonarResponse = { status: response.status, json: () => response.json() };
    return answer;
  };
}

export function failureReason(command: string[], result: ExecResult): string {
  if (result.timedOut) return `${command.join(' ')} timed out`;
  const detail = (result.stderr || result.stdout).trim().slice(-300) || `exit ${result.code}`;
  return `${command.join(' ')} failed: ${detail}`;
}

// Runs the target's coverage command in the working copy. The old report is deleted first, so only the
// report this run writes is ever read.
export function coverageRunner(exec: Exec, dir: string, command: string[]): () => Promise<CoverageRun> {
  const report = join(dir, 'coverage', 'lcov.info');
  return async () => {
    await rm(report, { force: true });
    if (command.length === 0) return { ok: false, reason: 'no target.tests.coverage command is configured' };
    const result = await exec(command, { cwd: dir });
    if (result.code !== 0 || result.timedOut) return { ok: false, reason: failureReason(command, result) };
    const lcov = await readFile(report, 'utf8').catch(() => undefined);
    if (lcov === undefined) return { ok: false, reason: 'coverage/lcov.info was not written' };
    return { ok: true, lcov };
  };
}

// Runs the target's checks in order; the first failure is the reason the ticket fails.
export function checksRunner(
  exec: Exec,
  dir: string,
  commands: string[][],
): () => Promise<{ ok: boolean; reason?: string }> {
  return async () => {
    for (const command of commands) {
      const result = await exec(command, { cwd: dir });
      if (result.code !== 0 || result.timedOut) return { ok: false, reason: failureReason(command, result) };
    }
    return { ok: true };
  };
}

const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'];

async function readOrEmpty(file: string): Promise<string> {
  return readFile(file, 'utf8').catch(() => '');
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

// The install key: the install commands and every lockfile, so any change to either installs again.
export async function installKey(dir: string, install: string[][]): Promise<string> {
  const parts = [JSON.stringify(install)];
  for (const name of LOCKFILES) parts.push(name, await readOrEmpty(join(dir, name)));
  return createHash('sha256').update(parts.join('\n')).digest('hex');
}

async function installOnce(exec: Exec, dir: string, install: string[][]): Promise<void> {
  for (const command of install) {
    const result = await exec(command, { cwd: dir, timeoutMs: INSTALL_TIMEOUT_MS });
    if (result.code !== 0 || result.timedOut) throw new Error(failureReason(command, result));
  }
}

// An install that fails or times out is tried once more; the one line says why it is tried again.
async function installWithRetry(exec: Exec, dir: string, install: string[][], say?: (line: string) => void): Promise<void> {
  try {
    await installOnce(exec, dir, install);
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).split('\n')[0];
    say?.(`install failed, trying once more: ${reason}`);
    await installOnce(exec, dir, install);
  }
}

// Installs the dependencies, unless the marker holds this install key and node_modules is still there.
export async function prepareWorkspace(
  workspace: { ensure: () => Promise<void> },
  exec: Exec,
  dir: string,
  install: string[][],
  marker?: string,
  say?: (line: string) => void,
): Promise<void> {
  await workspace.ensure();
  const key = await installKey(dir, install);
  if (marker !== undefined && (await readOrEmpty(marker)) === key && (await exists(join(dir, 'node_modules')))) return;
  await installWithRetry(exec, dir, install, say);
  if (marker !== undefined) {
    await mkdir(dirname(marker), { recursive: true });
    await writeFile(marker, key);
  }
}

// An install line is split on whitespace into argv; no shell is involved.
export function splitCommand(line: string): string[] {
  return line.trim().split(/\s+/);
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value !== '';
}

// Resolves after ms, or at once when the signal aborts, so a stop never waits out a patrol or refusal wait.
function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolveSleep) => {
    if (signal?.aborted) {
      resolveSleep();
      return;
    }
    const timer = setTimeout(done, ms);
    function done(): void {
      signal?.removeEventListener('abort', done);
      clearTimeout(timer);
      resolveSleep();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

// Builds every real module the shift needs, with the timeouts and paths the program uses. One crew
// and one Sonar client are shared, so every model call and SonarQube request is counted once.
export function wireShift(input: WireInput): Wired {
  const { config, env, cwd, nightId } = input;
  const secrets = [env.ANTHROPIC_API_KEY, env.SONAR_TOKEN].filter(nonEmpty);
  const exec = redactingExec(input.exec ?? runProcess, secrets);
  const dir = resolve(cwd, config.target.workspace);
  const git = withDefaultTimeout(gitExec(exec, env), GIT_TIMEOUT_MS);
  const target = targetExec(exec, env);
  const checks = withDefaultTimeout(target, CHECK_TIMEOUT_MS);
  const workspace = createWorkspace({
    exec: git,
    dir,
    repo: { url: input.repoUrl ?? `https://github.com/${config.target.repo}.git` },
    nightBranch: config.target.nightBranch,
  });
  const github = createGitHub({
    exec: git,
    repo: config.target.repo,
    nightBranch: config.target.nightBranch,
    hide: (text) => hideSecrets(text, secrets),
  });
  const sonar = createSonar({
    host: config.sonar.host,
    token: env.SONAR_TOKEN ?? '',
    organization: config.sonar.organization,
    projectKey: config.sonar.projectKey,
    fetch: sonarFetch(input.transport),
    sleep: input.sleep ?? sleepFor,
  });
  const crew = createCrew({ config, provider: input.provider });
  const fundi = createFundi({
    config: config.tirion,
    dir,
    night: nightId,
    sessionsPath: resolve(cwd, '.zamu', 'sessions.json'),
    env,
    launchPrefix: input.launchPrefix,
    testsExample: config.target.tests?.example,
  });
  const attempt: AttemptDeps = {
    workspace,
    github,
    sonar,
    fundi,
    runChecks: checksRunner(checks, dir, config.target.checks),
    coverage: config.target.tests ? coverageRunner(checks, dir, config.target.tests.coverage) : undefined,
    readSource: (file) => readFile(join(dir, file), 'utf8'),
    discard: () => workspace.discard(),
    limits: config.limits,
    runtime: crew.runtime,
    inspector: crew.inspector,
    runStorePath: resolve(cwd, '.zamu', 'workflow-runs.json'),
    gate: { timeoutMs: GATE_TIMEOUT_MS, pollMs: GATE_POLL_MS },
    diffChars: DIFF_CHARS,
    testMaxLines: config.target.tests?.maxLines,
  };
  const deps: ShiftDeps = {
    clock: input.clock ?? (() => new Date()),
    sleep: input.sleep ?? sleepFor,
    pid: process.pid,
    isAlive: processAlive,
    lockPath: resolve(cwd, '.zamu', 'shift.lock'),
    runsDir: resolve(cwd, 'runs'),
    crew,
    sonar,
    attempt,
    report: async (dir, ledger) => {
      // Once the spending cap is reached the report is written without a model call: a refused clerk
      // makes the report use its plain opening.
      await reportNight(dir, ledger, targetOf(config), (facts) =>
        ledger.capReachedAt === undefined
          ? crew.clerk(facts)
          : Promise.reject(new Error('the spending cap was reached; no model call for the report')),
      );
    },
    lessons: createLessons(resolve(cwd, DEFAULT_LESSONS_PATH)),
    morning: (ledger) => github.morning({ title: morningTitle(ledger), body: morningBody(ledger), refresh: ledger.tickets.some((ticket) => ticket.status === 'landed') }),
    stop: input.stop,
    echo: input.out,
    secrets,
    nightId: input.nightId,
  };
  return {
    deps,
    prepare: () =>
      prepareWorkspace(workspace, target, dir, config.target.install.map(splitCommand), resolve(cwd, '.zamu', 'install.hash'), input.out),
  };
}
