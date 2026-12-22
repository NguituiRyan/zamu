import { existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadConfig, type Env, type ZamuConfig } from './config.ts';
import { formatCheck, REQUIRED_SECRETS, runDoctor } from './doctor.ts';
import type { Exec } from './exec.ts';
import { run as runProcess } from './exec.ts';
import { openLedger, type Ledger } from './ledger.ts';
import { createCrew } from './crew/agents.ts';
import { checkTirion, type StartupCheck } from './tirion.ts';
import { initTarget } from './init-target.ts';
import { newestNight, reportNight, targetOf } from './report.ts';
import { nightIdFor, openNight } from './shift-night.ts';
import { ShiftLockedError } from './shift-lock.ts';
import { runShift, type RunShiftOptions, type ShiftResult } from './shift.ts';
import { wireShift, type Clock, type Sleep, type Wired, type WireInput } from './wire.ts';

const DEFAULT_CONFIG = 'zamu.config.json';
const USAGE =
  'usage: zamu <start [--hours N] | status | doctor | report [night-id] | init-target [--yes] [--sonar-properties path]> [--config path]';

export interface CliIo {
  cwd: string;
  env: Env;
  out: (line: string) => void;
  err: (line: string) => void;
  stop?: AbortSignal;
  exec?: Exec;
  transport?: typeof fetch;
  clock?: Clock;
  sleep?: Sleep;
  // Test seams: the real wiring and the real shift are used when these are absent.
  wire?: (input: WireInput) => Wired;
  shift?: (options: RunShiftOptions) => Promise<ShiftResult>;
  // Starts Tirion once before a shift; the real check when absent.
  startTirion?: (config: ZamuConfig) => Promise<StartupCheck>;
}

interface Flags {
  hours?: string;
  config?: string;
  yes?: boolean;
  sonarProperties?: string;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function summaryLines(ledger: Ledger): string[] {
  const count = (status: Ledger['tickets'][number]['status']): number =>
    ledger.tickets.filter((ticket) => ticket.status === status).length;
  return [
    `${ledger.nightId}${ledger.finishedAt ? ' (finished)' : ' (in progress)'}`,
    `tickets: ${ledger.tickets.length} planned, ${count('landed')} landed, ${count('parked')} parked, ${count('todo')} waiting`,
    `spend: $${ledger.costUsd.toFixed(2)}, restarts: ${ledger.restarts.length}`,
  ];
}

function missingSecrets(env: Env): string[] {
  return REQUIRED_SECRETS.filter((name) => (env[name] ?? '') === '');
}

// Loads the config, applies --hours, and checks the secrets. Returns the reason on failure.
async function prepareConfig(flags: Flags, io: CliIo): Promise<{ config: ZamuConfig } | { error: string }> {
  let config: ZamuConfig;
  try {
    config = await loadConfig(resolve(io.cwd, flags.config ?? DEFAULT_CONFIG), io.env);
  } catch (error) {
    return { error: messageOf(error) };
  }
  const missing = missingSecrets(io.env);
  if (missing.length > 0) return { error: `${missing.join(', ')} not set; put it in the environment or .env` };
  if (flags.hours === undefined) return { config };
  const hours = Number(flags.hours);
  if (!Number.isFinite(hours) || hours <= 0) return { error: `--hours must be a positive number, got ${flags.hours}` };
  return { config: { ...config, shift: { ...config.shift, hours } } };
}

async function start(flags: Flags, io: CliIo): Promise<number> {
  const prepared = await prepareConfig(flags, io);
  if ('error' in prepared) {
    io.err(prepared.error);
    return 1;
  }
  // A Tirion that cannot start would fail every ticket in the night, so the shift does not begin.
  const startTirion = io.startTirion ?? ((config: ZamuConfig) => checkTirion({ config: config.tirion, env: io.env }));
  const check = await startTirion(prepared.config);
  if (!check.ok) {
    io.err(`Tirion did not start: ${check.detail}`);
    return 1;
  }
  const runsDir = resolve(io.cwd, 'runs');
  const existing = await openNight(runsDir);
  const nightId = existing?.store.ledger().nightId ?? nightIdFor((io.clock ?? (() => new Date()))());
  const wired = (io.wire ?? wireShift)({
    config: prepared.config,
    env: io.env,
    cwd: io.cwd,
    nightId,
    out: io.out,
    stop: io.stop,
    exec: io.exec,
    transport: io.transport,
    clock: io.clock,
    sleep: io.sleep,
  });
  try {
    await wired.prepare();
    await (io.shift ?? runShift)({ config: prepared.config, deps: wired.deps });
    return 0;
  } catch (error) {
    io.err(messageOf(error));
    return error instanceof ShiftLockedError ? 2 : 1;
  }
}

async function status(io: CliIo): Promise<number> {
  const night = await openNight(resolve(io.cwd, 'runs'));
  if (night === undefined) {
    io.out('no night in progress');
    return 0;
  }
  for (const line of summaryLines(night.store.ledger())) io.out(line);
  return 0;
}

// Writes morning-report.md and morning-report.html for a night: the named one, or the newest.
async function report(nightId: string | undefined, flags: Flags, io: CliIo): Promise<number> {
  const prepared = await prepareConfig(flags, io);
  if ('error' in prepared) {
    io.err(prepared.error);
    return 1;
  }
  const runsDir = resolve(io.cwd, 'runs');
  const id = nightId ?? (await newestNight(runsDir));
  if (id === undefined) {
    io.err('no night to report');
    return 1;
  }
  const dir = resolve(runsDir, id);
  const store = await openLedger(dir);
  if (store === undefined) {
    io.err(`no night named ${id}`);
    return 1;
  }
  const crew = createCrew({ config: prepared.config });
  await reportNight(dir, store.ledger(), targetOf(prepared.config), (facts) => crew.clerk(facts));
  io.out(`wrote ${resolve(dir, 'morning-report.html')}`);
  return 0;
}

// Prepares the target repository for its first night. Without --yes it only prints the plan.
async function initTargetCommand(flags: Flags, io: CliIo): Promise<number> {
  let config: ZamuConfig;
  try {
    config = await loadConfig(resolve(io.cwd, flags.config ?? DEFAULT_CONFIG), io.env);
  } catch (error) {
    io.err(messageOf(error));
    return 1;
  }
  try {
    await initTarget({
      config,
      cwd: io.cwd,
      exec: io.exec ?? runProcess,
      yes: flags.yes === true,
      sonarPropertiesPath: flags.sonarProperties,
      out: io.out,
    });
    return 0;
  } catch (error) {
    io.err(messageOf(error));
    return 1;
  }
}

async function doctor(flags: Flags, io: CliIo): Promise<number> {
  const checks = await runDoctor({
    cwd: io.cwd,
    env: io.env,
    configPath: resolve(io.cwd, flags.config ?? DEFAULT_CONFIG),
    exec: io.exec ?? runProcess,
    transport: io.transport,
  });
  for (const check of checks) io.out(formatCheck(check));
  return checks.some((check) => check.status === 'fail') ? 1 : 0;
}

const NIGHT_ID = /^night-[0-9A-Za-z-]+$/;

// Edge check for --config: a .json file inside the current folder. Returns the resolved path.
function checkedConfigPath(value: string | undefined, cwd: string): string {
  const folder = resolve(cwd);
  const path = resolve(folder, value ?? DEFAULT_CONFIG);
  if (!path.endsWith('.json') || !path.startsWith(folder + sep)) {
    throw new Error(`--config must be a .json file inside ${folder}, got ${value ?? DEFAULT_CONFIG}`);
  }
  return path;
}

// Edge check for a night id: a plain name whose folder lies inside runs/.
function checkedNightId(id: string, cwd: string): string {
  const runsDir = resolve(cwd, 'runs');
  if (!NIGHT_ID.test(id) || !resolve(runsDir, id).startsWith(runsDir + sep)) {
    throw new Error(`${id} is not a night id (night- followed by letters, digits or dashes)`);
  }
  return id;
}

// Runs one command and returns its exit code. Errors are printed as one line, never as a stack.
export async function main(argv: string[], io: CliIo): Promise<number> {
  let flags: Flags;
  let command: string | undefined;
  let nightId: string | undefined;
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        hours: { type: 'string' },
        config: { type: 'string' },
        yes: { type: 'boolean' },
        'sonar-properties': { type: 'string' },
      },
    });
    flags = {
      hours: parsed.values.hours,
      config: parsed.values.config,
      yes: parsed.values.yes,
      sonarProperties: parsed.values['sonar-properties'],
    };
    command = parsed.positionals[0];
    nightId = parsed.positionals[1];
  } catch (error) {
    io.err(messageOf(error));
    io.err(USAGE);
    return 1;
  }
  try {
    flags.config = checkedConfigPath(flags.config, io.cwd);
    if (command === 'report' && nightId !== undefined) nightId = checkedNightId(nightId, io.cwd);
  } catch (error) {
    io.err(messageOf(error));
    return 1;
  }
  switch (command) {
    case 'start':
      return start(flags, io);
    case 'status':
      return status(io);
    case 'doctor':
      return doctor(flags, io);
    case 'report':
      return report(nightId, flags, io);
    case 'init-target':
      return initTargetCommand(flags, io);
    default:
      io.err(USAGE);
      return 1;
  }
}

function isEntry(): boolean {
  const script = process.argv[1];
  return script !== undefined && resolve(script) === fileURLToPath(import.meta.url);
}

if (isEntry()) {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const io: CliIo = {
    cwd: process.cwd(),
    env: process.env,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  };
  main(process.argv.slice(2), io)
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      io.err(messageOf(error));
      process.exitCode = 1;
    });
}
