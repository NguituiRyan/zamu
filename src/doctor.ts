import { resolve } from 'node:path';
import { loadConfig, type Env, type ZamuConfig } from './config.ts';
import type { Exec, ExecResult } from './exec.ts';
import { createSonar } from './sonar.ts';
import { sonarFetch } from './wire.ts';

export const REQUIRED_SECRETS = ['ANTHROPIC_API_KEY', 'SONAR_TOKEN'] as const;
const DOCTOR_TIMEOUT_MS = 60_000;
const MIN_NODE_MAJOR = 24;

export type CheckStatus = 'ok' | 'fail' | 'skip';

export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface DoctorOptions {
  cwd: string;
  env: Env;
  configPath: string;
  exec: Exec;
  transport?: typeof fetch;
  version?: string;
}

const LABEL: Record<CheckStatus, string> = { ok: 'ok', fail: 'FAIL', skip: 'skip' };

// One line per check: status, name and a short detail.
export function formatCheck(check: Check): string {
  return `${LABEL[check.status].padEnd(4)} ${check.name.padEnd(13)} ${check.detail}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Joins a multi-line message into one line, so each check prints on a single line.
function flatten(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trim().replace(/^- /, ''))
    .filter((line) => line !== '')
    .join('; ');
}

async function probe(name: string, work: () => Promise<string>): Promise<Check> {
  try {
    return { name, status: 'ok', detail: await work() };
  } catch (error) {
    return { name, status: 'fail', detail: flatten(messageOf(error)) };
  }
}

async function runOrThrow(options: DoctorOptions, command: string[], cwd: string): Promise<ExecResult> {
  const result = await options.exec(command, { cwd, timeoutMs: DOCTOR_TIMEOUT_MS });
  if (result.timedOut) throw new Error(`${command[0] ?? 'command'} timed out`);
  if (result.code !== 0) {
    throw new Error((result.stderr || result.stdout).trim() || `${command.join(' ')} exited with ${result.code}`);
  }
  return result;
}

function nodeCheck(version: string): Check {
  const major = Number(version.replace(/^v/, '').split('.')[0]);
  if (major >= MIN_NODE_MAJOR) return { name: 'node', status: 'ok', detail: version };
  return { name: 'node', status: 'fail', detail: `${version}; Node ${MIN_NODE_MAJOR} or newer is needed` };
}

async function loadedConfig(options: DoctorOptions): Promise<{ config?: ZamuConfig; check: Check }> {
  try {
    const config = await loadConfig(options.configPath, options.env);
    return { config, check: { name: 'config', status: 'ok', detail: options.configPath } };
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    const detail = missing ? `no config file at ${options.configPath}` : flatten(messageOf(error));
    return { check: { name: 'config', status: 'fail', detail } };
  }
}

function tokensCheck(env: Env): Check {
  const missing = REQUIRED_SECRETS.filter((name) => (env[name] ?? '') === '');
  if (missing.length === 0) return { name: 'tokens', status: 'ok', detail: 'ANTHROPIC_API_KEY and SONAR_TOKEN are set' };
  return { name: 'tokens', status: 'fail', detail: `${missing.join(', ')} not set` };
}

async function nightBranchCheck(options: DoctorOptions, config: ZamuConfig): Promise<Check> {
  const dir = resolve(options.cwd, config.target.workspace);
  const branch = config.target.nightBranch;
  return probe('night branch', async () => {
    const result = await options.exec(['git', 'ls-remote', '--exit-code', '--heads', 'origin', branch], {
      cwd: dir,
      timeoutMs: DOCTOR_TIMEOUT_MS,
    });
    if (result.code === 2) throw new Error(`${branch} is not on origin (workspace ${dir})`);
    if (result.code !== 0 || result.timedOut) throw new Error(`git ls-remote failed for ${branch}`);
    return `${branch} is on origin`;
  });
}

// A doctor run never retries SonarQube: a slow answer is reported at once.
async function noRetry(): Promise<void> {
  throw new Error('SonarQube did not answer');
}

async function sonarCheck(options: DoctorOptions, config: ZamuConfig): Promise<Check> {
  return probe('sonarqube', async () => {
    const sonar = createSonar({
      host: config.sonar.host,
      token: options.env.SONAR_TOKEN ?? '',
      organization: config.sonar.organization,
      projectKey: config.sonar.projectKey,
      fetch: sonarFetch(options.transport),
      sleep: noRetry,
    });
    const totals = await sonar.totals();
    return `${config.sonar.projectKey} has ${totals.issues} open issues`;
  });
}

async function configuredChecks(options: DoctorOptions, config: ZamuConfig | undefined): Promise<Check[]> {
  if (config === undefined) {
    return [
      { name: 'night branch', status: 'skip', detail: 'needs a config file' },
      { name: 'sonarqube', status: 'skip', detail: 'needs a config file' },
    ];
  }
  return [await nightBranchCheck(options, config), await sonarCheck(options, config)];
}

// Runs every check and returns one result per check. Nothing here throws.
export async function runDoctor(options: DoctorOptions): Promise<Check[]> {
  const checks: Check[] = [nodeCheck(options.version ?? process.version)];
  checks.push(
    await probe('git', async () => (await runOrThrow(options, ['git', '--version'], options.cwd)).stdout.trim()),
  );
  checks.push(
    await probe('gh', async () => {
      await runOrThrow(options, ['gh', 'auth', 'status'], options.cwd);
      return 'signed in';
    }),
  );
  const loaded = await loadedConfig(options);
  checks.push(loaded.check);
  const tirion = loaded.config?.tirion.command ?? 'tirion';
  checks.push(
    await probe('tirion', async () => (await runOrThrow(options, [tirion, '--version'], options.cwd)).stdout.trim()),
  );
  checks.push(tokensCheck(options.env));
  checks.push(...(await configuredChecks(options, loaded.config)));
  return checks;
}
