import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ticket } from '../src/ledger.ts';
import { INTERRUPTED_NOTE, buildTask, createFundi, removeQuietly, type FundiConfig } from '../src/tirion.ts';

// Plays the part of Tirion: records its arguments, standard input and environment, then
// behaves as the working copy's mode.txt says.
const STAND_IN = `
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const resultFile = args[args.indexOf('--result-file') + 1];
const stdin = readFileSync(0, 'utf8');
const mode = readFileSync('mode.txt', 'utf8').trim();
const leaked = ['SONAR_TOKEN', 'GH_TOKEN'].filter((name) => process.env[name] !== undefined);
writeFileSync(resultFile + '.log.json', JSON.stringify({
  args, stdin, leaked, path: process.env.PATH ?? null, lang: process.env.LANG ?? null,
  anthropic: process.env.ANTHROPIC_API_KEY ?? null,
  tirionHome: process.env.TIRION_HOME ?? null,
}));
if (mode === 'sleep') await new Promise((done) => setTimeout(done, 5000));
// The real result file has no top-level status: the outcome says how the run ended.
const body = (fields) => ({ schema_version: 1, session_id: 'sess_ab12', stop_reason: 'end_turn', ...fields });
const usage = { session: { estimated_usd_micros: 1250000 } };
if (mode === 'completed') writeFileSync(resultFile, JSON.stringify(body({ outcome: { status: 'completed' }, exit_code: 0, final_text: 'Changed the thing.', usage })));
if (mode === 'incomplete') writeFileSync(resultFile, JSON.stringify(body({ outcome: { status: 'incomplete', reason: 'recovery_exhausted' }, exit_code: 1, final_text: 'Changed the thing.', usage })));
if (mode === 'failed') writeFileSync(resultFile, JSON.stringify(body({ outcome: { status: 'failed' }, exit_code: 1, final_text: 'could not fix' })));
if (mode === 'never-started') writeFileSync(resultFile, JSON.stringify(body({ outcome: { status: 'failed' }, exit_code: 1, final_text: '', error: 'provider refused the key', model_steps: 0, usage })));
if (mode === 'failed-error') writeFileSync(resultFile, JSON.stringify(body({ outcome: { status: 'failed' }, exit_code: 1, final_text: 'Summary text', error: 'tests could not run', model_steps: 3, usage })));
`;

const TICKET: Ticket = {
  id: 'T-007',
  rule: 'typescript:S1854',
  ruleName: 'Dead stores',
  file: 'src/a.ts',
  issues: [{ key: 'AX-1', line: 4, message: 'Remove this useless assignment' }],
  debtMinutes: 5,
  hint: 'remove the store',
  status: 'working',
  attempt: 1,
  branch: 'zamu/T-007',
  costUsd: 0,
  tirionSessions: [],
};

const PARENT_ENV = {
  ANTHROPIC_API_KEY: 'anthropic-key',
  TIRION_HOME: 'tirion-home',
  SONAR_TOKEN: 'sonar-secret',
  GH_TOKEN: 'gh-secret',
  PATH: '/usr/local/bin:/usr/bin',
  LANG: 'en_US.UTF-8',
};

interface Fixture {
  root: string;
  dir: string;
  script: string;
  sessionsPath: string;
}

async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'zamu-tirion-'));
  const previousKey = process.env.OMEGA_STORE_KEY;
  try {
    const dir = join(root, 'work');
    await mkdir(dir);
    // Omega encrypts its session store with this key; supply it so no key file is written to the home folder.
    process.env.OMEGA_STORE_KEY = randomBytes(32).toString('base64');
    const script = join(root, 'tirion.mjs');
    await writeFile(script, STAND_IN);
    await run({ root, dir, script, sessionsPath: join(root, 'runs', 'sessions.json') });
  } finally {
    if (previousKey === undefined) delete process.env.OMEGA_STORE_KEY;
    else process.env.OMEGA_STORE_KEY = previousKey;
    await rm(root, { recursive: true, force: true });
  }
}

function configFor(timeoutSeconds = 60): FundiConfig {
  return { command: process.execPath, model: 'claude-haiku-5-5', providerProfile: 'anthropic', timeoutSeconds };
}

function fundiFor(fixture: Fixture, timeoutSeconds?: number) {
  return createFundi({
    config: configFor(timeoutSeconds),
    dir: fixture.dir,
    night: 'n1',
    sessionsPath: fixture.sessionsPath,
    env: PARENT_ENV,
    launchPrefix: [fixture.script],
  });
}

async function setMode(fixture: Fixture, mode: string): Promise<void> {
  await writeFile(join(fixture.dir, 'mode.txt'), mode);
}

async function logOf(fixture: Fixture, session: string): Promise<Record<string, unknown>> {
  const file = join(fixture.root, 'runs', 'fundi', `${session}.result.json.log.json`);
  return JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
}

test('a cleanup that always fails is tried three times and never throws', async () => {
  let tries = 0;
  const alwaysBusy = async (): Promise<void> => {
    tries += 1;
    throw new Error('EBUSY: resource busy or locked');
  };
  await assert.doesNotReject(removeQuietly('C:/tmp/zamu-tirion-check-x', alwaysBusy));
  assert.equal(tries, 3);
});

test('a cleanup that fails once and then works stops at the second try', async () => {
  let tries = 0;
  await removeQuietly('x', async () => {
    tries += 1;
    if (tries === 1) throw new Error('EBUSY');
  });
  assert.equal(tries, 2);
});

test('buildTask names the file, each issue with its line, message and rule, the hint and the limits', () => {
  const task = buildTask(TICKET, 'tests were deleted', ['keep diffs small']);
  assert.match(task, /src\/a\.ts/);
  assert.match(task, /src\/a\.ts:4 Remove this useless assignment \(rule typescript:S1854, issue AX-1\)/);
  assert.match(task, /Hint: remove the store/);
  assert.match(task, /The last attempt was sent back: tests were deleted/);
  assert.match(task, /- keep diffs small/);
  assert.match(task, /Line numbers may have moved a little since the analysis: go by the message\./);
  assert.match(task, /NOSONAR/);
  assert.match(task, /Do not commit/);
  assert.match(task, /Do not run the project's checks, tests or installs/);
  assert.doesNotMatch(task, /if it is quick/);
});

test('fix launches Tirion with the documented arguments and the task on standard input', async () => {
  await withFixture(async (fixture) => {
    await setMode(fixture, 'completed');
    const result = await fundiFor(fixture).fix({ ticket: TICKET, attempt: 1, lessons: ['a lesson'] });
    const session = 'n1-T-007-1';
    const resultFile = join(fixture.root, 'runs', 'fundi', `${session}.result.json`);
    const log = await logOf(fixture, session);
    assert.deepEqual(log.args, [
      '--prompt', '-', '--session-id', session, '--resume-existing',
      '--mode', 'build', '--access', 'workspace',
      '--prompt-permission-mode', 'fail-on-ask', '--no-subagents',
      '--build-provider-profile', 'anthropic', '--build-base-model', 'claude-haiku-5-5',
      '--timeout', '60', '--format', 'text', '--result-file', resultFile,
    ]);
    assert.match(String(log.stdin), /src\/a\.ts/);
    assert.ok(!String(log.stdin).startsWith(INTERRUPTED_NOTE));
    assert.equal(result.session, session);
    assert.equal(result.status, 'done');
    assert.equal(result.costUsd, 1.25);
    assert.equal(result.summary, 'Changed the thing.');
    assert.equal(typeof result.omegaSession, 'string');
  });
});

test('a second launch of the same attempt is told it was interrupted', async () => {
  await withFixture(async (fixture) => {
    await setMode(fixture, 'sleep');
    const first = await fundiFor(fixture, 1).fix({ ticket: TICKET, attempt: 1 });
    assert.equal(first.status, 'timeout');
    await setMode(fixture, 'completed');
    const second = await fundiFor(fixture).fix({ ticket: TICKET, attempt: 1 });
    assert.equal(second.session, first.session);
    const log = await logOf(fixture, second.session);
    assert.ok(String(log.stdin).startsWith(INTERRUPTED_NOTE));
    assert.equal(second.status, 'done');
  });
});

test('only the listed variables reach Tirion, never SONAR_TOKEN or GH_TOKEN', async () => {
  await withFixture(async (fixture) => {
    await setMode(fixture, 'completed');
    const result = await fundiFor(fixture).fix({ ticket: TICKET, attempt: 1 });
    const log = await logOf(fixture, result.session);
    assert.deepEqual(log.leaked, []);
    assert.equal(log.anthropic, 'anthropic-key');
    assert.equal(log.tirionHome, join(fixture.root, 'runs', 'tirion-home'));
    assert.equal(log.path, PARENT_ENV.PATH);
    assert.equal(log.lang, PARENT_ENV.LANG);
  });
});

test('an incomplete run is done, and its summary says why Tirion stopped', async () => {
  await withFixture(async (fixture) => {
    await setMode(fixture, 'incomplete');
    const result = await fundiFor(fixture).fix({ ticket: TICKET, attempt: 1 });
    assert.equal(result.status, 'done');
    assert.equal(result.summary, 'Tirion stopped early (recovery_exhausted). Changed the thing.');
    assert.equal(result.costUsd, 1.25);
  });
});

test('a failed result file gives status failed, its summary and no cost', async () => {
  await withFixture(async (fixture) => {
    await setMode(fixture, 'failed');
    const result = await fundiFor(fixture).fix({ ticket: TICKET, attempt: 1 });
    assert.equal(result.status, 'failed');
    assert.equal(result.summary, 'could not fix');
    assert.equal(result.costUsd, 0);
  });
});

test('a failed run with an error says the error, not the final text', async () => {
  await withFixture(async (fixture) => {
    await setMode(fixture, 'failed-error');
    const result = await fundiFor(fixture).fix({ ticket: TICKET, attempt: 1 });
    assert.equal(result.status, 'failed');
    assert.equal(result.summary, 'tests could not run');
  });
});

test('a run that never reaches the model is unstarted, and its summary says Tirion did not start', async () => {
  await withFixture(async (fixture) => {
    await setMode(fixture, 'never-started');
    const result = await fundiFor(fixture).fix({ ticket: TICKET, attempt: 1 });
    assert.equal(result.status, 'unstarted');
    assert.match(result.summary, /^Tirion did not start: provider refused the key/);
  });
});

test('the settings file names the provider and never holds the key', async () => {
  await withFixture(async (fixture) => {
    await setMode(fixture, 'completed');
    await fundiFor(fixture).fix({ ticket: TICKET, attempt: 1 });
    const settings = await readFile(join(fixture.root, 'runs', 'tirion-home', 'config', 'user-settings.toml'), 'utf8');
    assert.match(settings, /anthropic/);
    assert.doesNotMatch(settings, /anthropic-key/);
  });
});

test('a missing result file gives status failed', async () => {
  await withFixture(async (fixture) => {
    await setMode(fixture, 'missing');
    const result = await fundiFor(fixture).fix({ ticket: TICKET, attempt: 1 });
    assert.equal(result.status, 'failed');
    assert.equal(result.summary, 'Tirion wrote no result file.');
    assert.equal(result.costUsd, 0);
  });
});

test('a run that outlives its time limit gives status timeout', async () => {
  await withFixture(async (fixture) => {
    await setMode(fixture, 'sleep');
    const result = await fundiFor(fixture, 1).fix({ ticket: TICKET, attempt: 1 });
    assert.equal(result.status, 'timeout');
  });
});
