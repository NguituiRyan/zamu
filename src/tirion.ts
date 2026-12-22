import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
import { REFUSAL_PREFIX } from './refusal.ts';

export type FundiConfig = ZamuConfig['tirion'];
export type FundiStatus = 'done' | 'failed' | 'timeout' | 'refused';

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
  'TIRION_HOME',
] as const;

const LIMITS = [
  'Limits: change only what the issues need. Keep behaviour the same.',
  'Do not add suppressions (NOSONAR, eslint-disable, @ts-ignore, @ts-expect-error, @ts-nocheck).',
  'Do not add dependencies. Do not change configuration, package.json or lockfiles. Do not commit.',
  "Do not run the project's checks, tests or installs: they run right after you finish, and a failure comes back to you.",
  'Finish with one sentence saying what changed.',
].join('\n');

export function buildTask(ticket: Ticket, feedback?: string, lessons: readonly string[] = []): string {
  const parts = [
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
  parts.push(LIMITS);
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
  usage?: { session?: { estimated_usd_micros?: unknown } };
}

interface Parsed {
  outcome: string;
  reason: string;
  summary: string;
  error: string;
  costUsd: number;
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
  if (parsed?.outcome === 'completed' || parsed?.outcome === 'incomplete') return 'done';
  return 'failed';
}

function summaryOf(parsed: Parsed | undefined): string {
  if (parsed === undefined) return 'Tirion wrote no result file.';
  if (isRefused(parsed)) return parsed.error.slice(0, 300);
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
    env: inheritedEnv(options.env ?? process.env),
  });
  return supervisor.wait(started.id);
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
        (interrupted ? `${INTERRUPTED_NOTE}\n\n` : '') + buildTask(input.ticket, input.feedback, input.lessons);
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
