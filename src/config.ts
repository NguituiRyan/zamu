import { readFile } from 'node:fs/promises';

export interface TestsConfig {
  dir: string;
  include: string[];
  exclude: string[];
  minUncovered: number;
  maxLines: number;
  coverage: string[];
  example?: string;
}

export interface ZamuConfig {
  target: {
    repo: string;
    nightBranch: string;
    workspace: string;
    install: string[];
    checks: string[][];
    tests?: TestsConfig;
  };
  sonar: { host: string; organization: string; projectKey: string };
  shift: { hours: number; maxUsd: number; patrolMinutes: number; maxAttempts: number };
  limits: { maxFiles: number; maxChangedLines: number; handsOff: string[] };
  tirion: { command: string; model: string; providerProfile: string; timeoutSeconds: number };
  agents: { model: string };
}

export type Env = Readonly<Record<string, string | undefined>>;

type Problems = string[];
type Fields = Record<string, unknown>;

const TOP_LEVEL = ['target', 'sonar', 'shift', 'limits', 'tirion', 'agents'] as const;
const TARGET_KEYS = ['repo', 'nightBranch', 'workspace', 'install', 'checks', 'tests'] as const;
const TESTS_KEYS = ['dir', 'include', 'exclude', 'minUncovered', 'maxLines', 'coverage', 'example'] as const;
const SONAR_KEYS = ['host', 'organization', 'projectKey'] as const;
const SHIFT_KEYS = ['hours', 'maxUsd', 'patrolMinutes', 'maxAttempts'] as const;
const LIMIT_KEYS = ['maxFiles', 'maxChangedLines', 'handsOff'] as const;
const TIRION_KEYS = ['command', 'model', 'providerProfile', 'timeoutSeconds'] as const;
const AGENT_KEYS = ['model'] as const;
const SECRET_NAMES = ['ANTHROPIC_API_KEY', 'SONAR_TOKEN'] as const;
const REPO_PATTERN = /^[^/\s]+\/[^/\s]+$/;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function at(where: string, key: string): string {
  return where === '' ? key : `${where}.${key}`;
}

function checkKeys(where: string, fields: Fields, allowed: readonly string[], problems: Problems): void {
  for (const key of Object.keys(fields)) {
    if (!allowed.includes(key)) problems.push(`${at(where, key)} is not a known setting`);
  }
}

function section(raw: Fields, name: string, allowed: readonly string[], problems: Problems): Fields {
  const value = raw[name];
  if (value === undefined) return {};
  if (!isFields(value)) {
    problems.push(`${name} must be an object`);
    return {};
  }
  checkKeys(name, value, allowed, problems);
  return value;
}

function text(where: string, fields: Fields, key: string, problems: Problems, fallback?: string): string {
  const value = fields[key];
  if (value === undefined) {
    if (fallback === undefined) problems.push(`${at(where, key)} is required`);
    return fallback ?? '';
  }
  if (typeof value !== 'string' || value.trim() === '') {
    problems.push(`${at(where, key)} must be a non-empty string`);
    return fallback ?? '';
  }
  return value;
}

function number(
  where: string,
  fields: Fields,
  key: string,
  problems: Problems,
  fallback: number,
  integer: boolean,
): number {
  const value = fields[key];
  if (value === undefined) return fallback;
  const valid =
    typeof value === 'number' && Number.isFinite(value) && value > 0 && (!integer || Number.isInteger(value));
  if (!valid) {
    problems.push(`${at(where, key)} must be a positive ${integer ? 'whole number' : 'number'}`);
    return fallback;
  }
  return value;
}

function list(where: string, fields: Fields, key: string, problems: Problems): string[] {
  const value = fields[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    problems.push(`${at(where, key)} must be a list of strings`);
    return [];
  }
  return value as string[];
}

function commands(where: string, fields: Fields, key: string, problems: Problems): string[][] {
  const value = fields[key];
  if (value === undefined) return [];
  const valid =
    Array.isArray(value) &&
    value.every((command) => Array.isArray(command) && command.length > 0 && command.every((part) => typeof part === 'string' && part !== ''));
  if (!valid) {
    problems.push(`${at(where, key)} must be a list of commands, each a non-empty array of strings`);
    return [];
  }
  return value as string[][];
}

function readTests(fields: Fields, problems: Problems): TestsConfig | undefined {
  const value = fields.tests;
  if (value === undefined) return undefined;
  if (!isFields(value)) {
    problems.push('target.tests must be an object');
    return undefined;
  }
  checkKeys('target.tests', value, TESTS_KEYS, problems);
  const example = value.example === undefined ? undefined : text('target.tests', value, 'example', problems);
  return {
    dir: text('target.tests', value, 'dir', problems),
    include: list('target.tests', value, 'include', problems),
    exclude: list('target.tests', value, 'exclude', problems),
    minUncovered: number('target.tests', value, 'minUncovered', problems, 8, true),
    maxLines: number('target.tests', value, 'maxLines', problems, 250, true),
    coverage: list('target.tests', value, 'coverage', problems),
    ...(example === undefined ? {} : { example }),
  };
}

function readTarget(raw: Fields, problems: Problems): ZamuConfig['target'] {
  const fields = section(raw, 'target', TARGET_KEYS, problems);
  const repo = text('target', fields, 'repo', problems);
  if (repo !== '' && !REPO_PATTERN.test(repo)) problems.push('target.repo must look like "owner/name"');
  const tests = readTests(fields, problems);
  return {
    repo,
    nightBranch: text('target', fields, 'nightBranch', problems, 'night-shift'),
    workspace: text('target', fields, 'workspace', problems, '.zamu/workspace'),
    install: list('target', fields, 'install', problems),
    checks: commands('target', fields, 'checks', problems),
    ...(tests === undefined ? {} : { tests }),
  };
}

function readSonar(raw: Fields, problems: Problems): ZamuConfig['sonar'] {
  const fields = section(raw, 'sonar', SONAR_KEYS, problems);
  return {
    host: text('sonar', fields, 'host', problems, 'https://sonarcloud.io'),
    organization: text('sonar', fields, 'organization', problems),
    projectKey: text('sonar', fields, 'projectKey', problems),
  };
}

function readShift(raw: Fields, problems: Problems): ZamuConfig['shift'] {
  const fields = section(raw, 'shift', SHIFT_KEYS, problems);
  return {
    hours: number('shift', fields, 'hours', problems, 7, false),
    maxUsd: number('shift', fields, 'maxUsd', problems, 5, false),
    patrolMinutes: number('shift', fields, 'patrolMinutes', problems, 10, false),
    maxAttempts: number('shift', fields, 'maxAttempts', problems, 2, true),
  };
}

function readLimits(raw: Fields, problems: Problems): ZamuConfig['limits'] {
  const fields = section(raw, 'limits', LIMIT_KEYS, problems);
  return {
    maxFiles: number('limits', fields, 'maxFiles', problems, 3, true),
    maxChangedLines: number('limits', fields, 'maxChangedLines', problems, 120, true),
    handsOff: list('limits', fields, 'handsOff', problems),
  };
}

function readTirion(raw: Fields, problems: Problems): ZamuConfig['tirion'] {
  const fields = section(raw, 'tirion', TIRION_KEYS, problems);
  return {
    command: text('tirion', fields, 'command', problems, 'tirion'),
    model: text('tirion', fields, 'model', problems, 'claude-haiku-5-5'),
    providerProfile: text('tirion', fields, 'providerProfile', problems, 'anthropic'),
    timeoutSeconds: number('tirion', fields, 'timeoutSeconds', problems, 900, true),
  };
}

function readAgents(raw: Fields, problems: Problems): ZamuConfig['agents'] {
  const fields = section(raw, 'agents', AGENT_KEYS, problems);
  return { model: text('agents', fields, 'model', problems, 'anthropic:claude-haiku-5-5') };
}

function readConfig(raw: Fields, problems: Problems): ZamuConfig {
  checkKeys('', raw, TOP_LEVEL, problems);
  return {
    target: readTarget(raw, problems),
    sonar: readSonar(raw, problems),
    shift: readShift(raw, problems),
    limits: readLimits(raw, problems),
    tirion: readTirion(raw, problems),
    agents: readAgents(raw, problems),
  };
}

function leakedSecrets(source: string, env: Env): string[] {
  return SECRET_NAMES.filter((name) => {
    const value = env[name];
    return value !== undefined && value.trim() !== '' && source.includes(value);
  });
}

function parseConfig(source: string, path: string): ZamuConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${(error as Error).message}`);
  }
  if (!isFields(raw)) throw new Error(`${path} must contain a JSON object`);
  const problems: Problems = [];
  const config = readConfig(raw, problems);
  if (problems.length > 0) {
    throw new Error(`${path} has ${problems.length} problem(s):\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  }
  return config;
}

export async function loadConfig(path: string, env: Env): Promise<ZamuConfig> {
  const source = await readFile(path, 'utf8');
  const leaked = leakedSecrets(source, env);
  if (leaked.length > 0) {
    throw new Error(`${path} holds a secret value (${leaked.join(', ')}); keep tokens in the environment only`);
  }
  return parseConfig(source, path);
}
