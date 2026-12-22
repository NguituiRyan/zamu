import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile,
  type SubagentSessionRecord,
} from '@future-agi/omega-core';
import type { ZamuConfig } from './config.ts';
import type { Ticket } from './ledger.ts';
import { REFUSAL_PREFIX, STARTUP_PREFIX } from './refusal.ts';
import { uncoveredRanges } from './untested.ts';

export type FundiConfig = ZamuConfig['tirion'];
export type FundiStatus = 'done' | 'failed' | 'timeout' | 'refused' | 'unstarted';

export interface FundiResult {
  status: FundiStatus;
  session: string;
  costUsd: number;
  summary: string;
  omegaSession: string;
}

export interface FixInput {
  ticket: Ticket;
  attempt: number;
  feedback?: string;
  lessons?: readonly string[];
}

export interface Fundi {
  fix(input: FixInput): Promise<FundiResult>;
}

export interface FundiOptions {
  config: FundiConfig;
  dir: string;
  night: string;
  sessionsPath: string;
  env?: Readonly<Record<string, string | undefined>>;
  // Arguments placed before the Tirion flags, such as a script path when Tirion is run through Node.
  launchPrefix?: readonly string[];
  supervisor?: SubagentSupervisor;
  // For tests tickets: the example test file the config names, whose style the new tests follow.
  testsExample?: string;
}

export const INTERRUPTED_NOTE =
  'You were interrupted while doing this task. Look at the working copy, keep what is already right, and finish it.';

// Only these names reach Tirion. Windows names are matched without regard to case.
const INHERITED_ENV = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'ComSpec',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'LANG',
  'ANTHROPIC_API_KEY',
] as const;

function issueLimits(file: string): string {
  return [
    `Limits: change only ${file}, the ticket's file, and no other file. Keep behaviour the same.`,
    'Do not add suppressions (NOSONAR, eslint-disable, @ts-ignore, @ts-expect-error, @ts-nocheck).',
    'Do not add dependencies. Do not change configuration, package.json or lockfiles. Do not commit.',
    "Do not run the project's checks, tests or installs: they run right after you finish, and a failure comes back to you.",
    'Finish with one sentence saying what changed.',
  ].join('\n');
}

const TESTS_LIMITS = [
  'Limits: write only the test file named below. Do not change the source file or any other file.',
  'Do not add .only, .skip, .todo or snapshots, and do not delete tests.',
  'Do not add dependencies. Do not change configuration, package.json or lockfiles. Do not commit.',
  "Do not run the project's checks, tests or installs: they run right after you finish, and a failure comes back to you.",
  'Finish with one sentence saying what the tests cover.',
].join('\n');

function testsParts(ticket: Ticket, example?: string): string[] {
  const lines = uncoveredRanges(ticket.untested?.lines ?? []);
  return [
    `Write tests for ${ticket.file} in ${ticket.testFile ?? ''}. These lines of ${ticket.file} are not run by any test yet: ${lines}. The tests must run them.`,
    example
      ? `Follow the style of the example test file ${example}, and import ${ticket.file} the way that example does.`
      : `Follow the style of the existing tests, and import ${ticket.file} the way they do.`,
    'Test what the code is supposed to do, with concrete expected values, including its error paths.',
    'Replace only what reaches the network, the database or the clock. Use the real code for everything else.',
    'Write no test that only checks that something is defined, and do not copy the implementation into the test.',
    'If the code itself looks wrong, write no test and answer with one line that starts with "FOUND: " and says what is wrong and where.',
  ];
}

export function buildTask(ticket: Ticket, feedback?: string, lessons: readonly string[] = [], example?: string): string {
  const tests = ticket.kind === 'tests';
  const parts = tests
    ? testsParts(ticket, example)
    : [
        `Fix the SonarQube issues in ${ticket.file}.`,
        `Rule ${ticket.rule}${ticket.ruleName ? ` (${ticket.ruleName})` : ''}. Issues:`,
        ...ticket.issues.map(
          (issue) => `- ${ticket.file}:${issue.line ?? '?'} ${issue.message} (rule ${ticket.rule}, issue ${issue.key})`,
        ),
      ];
  if (ticket.hint) parts.push(`Hint: ${ticket.hint}`);
  if (feedback) parts.push(`The last attempt was sent back: ${feedback}`);
  if (lessons.length > 0) parts.push('Lessons from earlier tickets:', ...lessons.map((lesson) => `- ${lesson}`));
  parts.push('Line numbers may have moved a little since the analysis: go by the message.');
  parts.push(tests ? TESTS_LIMITS : issueLimits(ticket.file));
  return parts.join('\n');
}

export function sessionId(night: string, ticketId: string, attempt: number): string {
  return `${night}-${ticketId}-${attempt}`.replace(/[^A-Za-z0-9-]/g, '-');
}

function tirionArgs(config: FundiConfig, session: string, resultFile: string): string[] {
  return [
    '--prompt',
    '-',
    '--session-id',
    session,
    '--resume-existing',
    '--mode',
    'build',
    '--access',
    'workspace',
    '--prompt-permission-mode',
    'fail-on-ask',
    '--no-subagents',
    '--build-provider-profile',
    config.providerProfile,
    '--build-base-model',
    config.model,
    '--timeout',
    String(config.timeoutSeconds),
    '--format',
    'text',
    '--result-file',
    resultFile,
  ];
}

function foldName(name: string): string {
  return process.platform === 'win32' ? name.toUpperCase() : name;
}

function inheritedEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const wanted = new Set(INHERITED_ENV.map(foldName));
  const picked: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && wanted.has(foldName(name))) picked[name] = value;
  }
  return picked;
}

interface TirionResultFile {
  outcome?: { status?: unknown; reason?: unknown };
  final_text?: unknown;
  error?: unknown;
  model_steps?: unknown;
  usage?: { session?: { estimated_usd_micros?: unknown } };
}

interface Parsed {
  outcome: string;
  reason: string;
  summary: string;
  error: string;
  costUsd: number;
  modelSteps: number | undefined;
}

async function readResult(file: string): Promise<Parsed | undefined> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null) return undefined;
  const fields = raw as TirionResultFile;
  const micros = fields.usage?.session?.estimated_usd_micros;
  return {
    outcome: typeof fields.outcome?.status === 'string' ? fields.outcome.status : '',
    reason: typeof fields.outcome?.reason === 'string' ? fields.outcome.reason : '',
    summary: typeof fields.final_text === 'string' ? fields.final_text : '',
    error: typeof fields.error === 'string' ? fields.error : '',
    costUsd: typeof micros === 'number' ? micros / 1e6 : 0,
    modelSteps: typeof fields.model_steps === 'number' ? fields.model_steps : undefined,
  };
}

// The provider refused the request (for example the spending limit was reached), so no work was done.
function isRefused(parsed: Parsed | undefined): boolean {
  return parsed?.error.startsWith(REFUSAL_PREFIX) === true;
}

// Only a run that ran out of time is a timeout. A run Tirion ended early still counts as done:
// the scope guard, the checks and SonarQube judge what it changed.
function outcomeOf(record: SubagentSessionRecord, parsed: Parsed | undefined): FundiStatus {
  if (record.status === 'timed_out') return 'timeout';
  if (isRefused(parsed)) return 'refused';
  if (neverStarted(parsed)) return 'unstarted';
  if (parsed?.outcome === 'completed' || parsed?.outcome === 'incomplete') return 'done';
  return 'failed';
}

// A run that failed before its first model call says something about this computer, not the ticket.
function neverStarted(parsed: Parsed | undefined): boolean {
  return parsed?.outcome === 'failed' && parsed.modelSteps === 0;
}

function summaryOf(parsed: Parsed | undefined): string {
  if (parsed === undefined) return 'Tirion wrote no result file.';
  if (isRefused(parsed)) return parsed.error.slice(0, 300);
  if (neverStarted(parsed)) {
    return `${STARTUP_PREFIX}: ${parsed.error || parsed.summary || 'no model call was made'}`.slice(0, 300);
  }
  if (parsed.outcome === 'failed' && parsed.error !== '') return parsed.error;
  if (parsed.outcome !== 'incomplete') return parsed.summary;
  return `Tirion stopped early (${parsed.reason || 'no reason given'}). ${parsed.summary}`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function runTirion(
  supervisor: SubagentSupervisor,
  options: FundiOptions,
  session: string,
  resultFile: string,
  task: string,
): Promise<SubagentSessionRecord> {
  await writeSettings(options);
  const args = [...(options.launchPrefix ?? []), ...tirionArgs(options.config, session, resultFile)];
  const profile = createShellSubagentProfile({
    id: 'tirion',
    name: 'Tirion',
    command: options.config.command,
    args,
    timeoutMs: options.config.timeoutSeconds * 1000,
  });
  const sandbox = new LocalSandbox({ mode: 'local', root: options.dir, inheritEnv: false });
  const started = await supervisor.start({
    task,
    profile,
    sandbox,
    cwd: options.dir,
    env: { ...inheritedEnv(options.env ?? process.env), TIRION_HOME: tirionHome(options.sessionsPath) },
  });
  return supervisor.wait(started.id);
}

// Tirion's own settings folder, next to the sessions file; the key is never written here.
export function tirionHome(sessionsPath: string): string {
  return join(dirname(sessionsPath), 'tirion-home');
}

// TOML basic strings use JSON's escapes for the plain text written here.
function tomlString(value: string): string {
  return JSON.stringify(value);
}

export function settingsToml(config: FundiConfig): string {
  const profile = tomlString(config.providerProfile);
  return [
    '[telemetry]',
    'enabled = false',
    '',
    '[traces]',
    'uploads_enabled = false',
    '',
    `[provider_profiles.${profile}]`,
    'service = "anthropic"',
    'authentication = { primary = { source = "environment", name = "ANTHROPIC_API_KEY" } }',
    '',
    '[model_profiles.fundi]',
    `provider_profile = ${profile}`,
    `base_model = ${tomlString(config.model)}`,
    '',
    '[roles]',
    'build = "fundi"',
    'plan = "fundi"',
    'ask = "fundi"',
    'utility = "fundi"',
    '',
  ].join('\n');
}

async function writeSettings(options: FundiOptions): Promise<void> {
  const file = join(tirionHome(options.sessionsPath), 'config', 'user-settings.toml');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, settingsToml(options.config));
}

export interface StartupCheck {
  ok: boolean;
  detail: string;
}

export type StartupOptions = Pick<FundiOptions, 'config' | 'env' | 'launchPrefix' | 'supervisor'>;

const STARTUP_TASK = 'Reply with one word: ok.';

async function startupRun(options: FundiOptions): Promise<StartupCheck> {
  const session = sessionId('check', 'startup', 1);
  const resultFile = join(dirname(options.sessionsPath), 'fundi', `${session}.result.json`);
  await mkdir(dirname(resultFile), { recursive: true });
  const supervisor =
    options.supervisor ?? new SubagentSupervisor({ store: new FileSubagentSessionStore(options.sessionsPath) });
  try {
    const record = await runTirion(supervisor, options, session, resultFile, STARTUP_TASK);
    const parsed = await readResult(resultFile);
    const status = outcomeOf(record, parsed);
    if (status === 'done') return { ok: true, detail: 'Tirion answered' };
    return { ok: false, detail: status === 'timeout' ? 'Tirion did not answer in time' : summaryOf(parsed) };
  } finally {
    if (options.supervisor === undefined) supervisor.dispose();
  }
}

// Starts Tirion once with a one-word prompt in an empty folder, with the Fundi's arguments and environment.
export async function checkTirion(options: StartupOptions, cleanup?: Cleanup): Promise<StartupCheck> {
  const root = await mkdtemp(join(tmpdir(), 'zamu-tirion-check-'));
  try {
    const dir = join(root, 'empty');
    await mkdir(dir);
    return await startupRun({ ...options, dir, night: 'startup', sessionsPath: join(root, 'runs', 'sessions.json') });
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  } finally {
    await removeQuietly(root, cleanup);
  }
}

// Deletes a temporary folder. Windows can hold a file for a moment, so a failed delete is retried, then the
// folder is left behind. The cleanup never throws, so it can never change the check's result.
export type Cleanup = (path: string) => Promise<void>;

const CLEANUP_TRIES = 3;

const removeTree: Cleanup = (path) => rm(path, { recursive: true, force: true });

export async function removeQuietly(path: string, cleanup: Cleanup = removeTree): Promise<void> {
  for (let attempt = 1; attempt <= CLEANUP_TRIES; attempt += 1) {
    try {
      await cleanup(path);
      return;
    } catch {
      if (attempt < CLEANUP_TRIES) await new Promise((done) => setTimeout(done, 100 * attempt));
    }
  }
}

export function createFundi(options: FundiOptions): Fundi {
  const resultDir = join(dirname(options.sessionsPath), 'fundi');
  return {
    async fix(input) {
      const session = sessionId(options.night, input.ticket.id, input.attempt);
      const resultFile = join(resultDir, `${session}.result.json`);
      const marker = join(resultDir, `${session}.started`);
      await mkdir(resultDir, { recursive: true });
      const interrupted = await exists(marker);
      const task =
        (interrupted ? `${INTERRUPTED_NOTE}\n\n` : '') +
        buildTask(input.ticket, input.feedback, input.lessons, options.testsExample);
      await rm(resultFile, { force: true });
      await writeFile(marker, `${new Date().toISOString()}\n`);

      const supervisor =
        options.supervisor ?? new SubagentSupervisor({ store: new FileSubagentSessionStore(options.sessionsPath) });
      try {
        const record = await runTirion(supervisor, options, session, resultFile, task);
        const parsed = await readResult(resultFile);
        return {
          status: outcomeOf(record, parsed),
          session,
          costUsd: parsed?.costUsd ?? 0,
          summary: summaryOf(parsed),
          omegaSession: record.id,
        };
      } finally {
        if (options.supervisor === undefined) supervisor.dispose();
      }
    },
  };
}
