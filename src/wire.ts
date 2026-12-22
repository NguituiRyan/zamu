import { join, resolve } from 'node:path';
import type { Env, ZamuConfig } from './config.ts';
import { createCrew } from './crew/agents.ts';
import type { AttemptDeps } from './crew/ticket-workflow.ts';
import { writeFileAtomic } from './files.ts';
import { createGitHub } from './github.ts';
import { run as runProcess, type Exec, type ExecResult } from './exec.ts';
import { DEFAULT_LESSONS_PATH, createLessons } from './lessons.ts';
import type { Ledger, Ticket } from './ledger.ts';
import { createFundi } from './tirion.ts';
import { processAlive } from './shift-lock.ts';
import type { ShiftDeps } from './shift.ts';
import { createSonar, type SonarFetch, type SonarResponse } from './sonar.ts';
import { createWorkspace } from './workspace.ts';

export const GIT_TIMEOUT_MS = 10 * 60_000;
export const CHECK_TIMEOUT_MS = 30 * 60_000;
export const SONAR_TIMEOUT_MS = 60_000;
export const GATE_TIMEOUT_MS = 45 * 60_000;
export const GATE_POLL_MS = 30_000;
export const DIFF_CHARS = 60_000;

export type Clock = () => Date;
export type Sleep = (ms: number) => Promise<void>;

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

export async function prepareWorkspace(
  workspace: { ensure: () => Promise<void> },
  exec: Exec,
  dir: string,
  install: string[][],
): Promise<void> {
  await workspace.ensure();
  for (const command of install) {
    const result = await exec(command, { cwd: dir });
    if (result.code !== 0 || result.timedOut) throw new Error(failureReason(command, result));
  }
}

// An install line is split on whitespace into argv; no shell is involved.
export function splitCommand(line: string): string[] {
  return line.trim().split(/\s+/);
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value !== '';
}

function sleepFor(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

// Writes the ledger totals. The clerk's opening lines are added when the report module exists.
export async function writeMorningReport(dir: string, ledger: Ledger): Promise<void> {
  const count = (status: Ticket['status']): number => ledger.tickets.filter((ticket) => ticket.status === status).length;
  const lines = [
    `# Morning report: ${ledger.nightId}`,
    '',
    `- Started ${ledger.startedAt}, ends ${ledger.endsAt}${ledger.finishedAt ? `, finished ${ledger.finishedAt}` : ''}`,
    `- Tickets: ${ledger.tickets.length} planned, ${count('landed')} landed, ${count('parked')} parked, ${count('todo')} waiting`,
    `- Spend: $${ledger.costUsd.toFixed(2)}`,
    `- Restarts: ${ledger.restarts.length}`,
  ];
  if (ledger.baseline && ledger.latest) {
    lines.push(`- Open issues: ${ledger.baseline.issues} at the start, ${ledger.latest.issues} now`);
  }
  await writeFileAtomic(join(dir, 'morning-report.md'), `${lines.join('\n')}\n`);
}

// Builds every real module the shift needs, with the timeouts and paths the program uses. One crew
// and one Sonar client are shared, so every model call and SonarQube request is counted once.
export function wireShift(input: WireInput): Wired {
  const { config, env, cwd, nightId } = input;
  const exec = input.exec ?? runProcess;
  const dir = resolve(cwd, config.target.workspace);
  const git = withDefaultTimeout(exec, GIT_TIMEOUT_MS);
  const checks = withDefaultTimeout(exec, CHECK_TIMEOUT_MS);
  const workspace = createWorkspace({
    exec: git,
    dir,
    repo: { url: `https://github.com/${config.target.repo}.git` },
    nightBranch: config.target.nightBranch,
  });
  const github = createGitHub({ exec: git, repo: config.target.repo, nightBranch: config.target.nightBranch });
  const sonar = createSonar({
    host: config.sonar.host,
    token: env.SONAR_TOKEN ?? '',
    organization: config.sonar.organization,
    projectKey: config.sonar.projectKey,
    fetch: sonarFetch(input.transport),
    sleep: input.sleep ?? sleepFor,
  });
  const crew = createCrew({ config });
  const fundi = createFundi({
    config: config.tirion,
    dir,
    night: nightId,
    sessionsPath: resolve(cwd, '.zamu', 'sessions.json'),
    env,
  });
  const attempt: AttemptDeps = {
    workspace,
    github,
    sonar,
    fundi,
    runChecks: checksRunner(checks, dir, config.target.checks),
    limits: config.limits,
    runtime: crew.runtime,
    inspector: crew.inspector,
    runStorePath: resolve(cwd, '.zamu', 'workflow-runs.json'),
    gate: { timeoutMs: GATE_TIMEOUT_MS, pollMs: GATE_POLL_MS },
    diffChars: DIFF_CHARS,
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
    report: writeMorningReport,
    lessons: createLessons(resolve(cwd, DEFAULT_LESSONS_PATH)),
    stop: input.stop,
    echo: input.out,
    secrets: [env.ANTHROPIC_API_KEY, env.SONAR_TOKEN].filter(nonEmpty),
    nightId: input.nightId,
  };
  return {
    deps,
    prepare: () => prepareWorkspace(workspace, git, dir, config.target.install.map(splitCommand)),
  };
}
