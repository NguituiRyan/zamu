import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Ledger } from '../src/ledger.ts';
import { run as runProcess } from '../src/exec.ts';
import { readEvents, type ShiftEvent } from '../src/report.ts';
import { ROOT_ENV, STAND_IN_NOTICE } from './stand-ins.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUN_SCRIPT = join(HERE, 'run.ts');
const STARTED = '.started';
const POLL_MS = 250;
const FIX_WAIT_MS = 5 * 60_000;
// Longer than the practice night (15 minutes), which ends early once every ticket is settled.
const FINISH_WAIT_MS = 20 * 60_000;

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export interface PlugResult {
  root: string;
  ok: boolean;
  checks: Check[];
}

interface Call {
  service: string;
  op: string;
  branch?: string;
  number?: number;
  merged?: boolean;
}

interface Saved {
  ticket: string;
  attempt: number;
  finished: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function exists(file: string): Promise<boolean> {
  return readFile(file).then(
    () => true,
    () => false,
  );
}

async function nightDirOf(root: string): Promise<string | undefined> {
  const names = await readdir(join(root, 'runs')).catch((): string[] => []);
  const first = names[0];
  return first === undefined ? undefined : join(root, 'runs', first);
}

function startRun(root: string, label: string): ChildProcess {
  const fd = openSync(join(root, `run-${label}.log`), 'a');
  try {
    return spawn(process.execPath, [RUN_SCRIPT], {
      cwd: root,
      env: { ...process.env, [ROOT_ENV]: root },
      stdio: ['ignore', fd, fd],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
  } finally {
    closeSync(fd);
  }
}

/** Kills the run and everything it started. taskkill is tried first on Windows; any other exit falls back to child.kill(). */
async function killTree(child: ChildProcess): Promise<void> {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    const result = await runProcess(['taskkill', '/pid', String(child.pid), '/T', '/F'], { cwd: process.cwd(), timeoutMs: 30_000 });
    if (result.code === 0) return;
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch {
      // The group is already gone; the direct child may still be alive.
    }
  }
  child.kill('SIGKILL');
}

function exitWithin(child: ChildProcess, ms: number): Promise<number | undefined> {
  return new Promise((done) => {
    const timer = setTimeout(() => done(undefined), ms);
    child.once('exit', (code) => {
      clearTimeout(timer);
      done(code ?? -1);
    });
  });
}

/** The marker the stand-in Tirion writes when a fix starts; it has no result file until the fix ends. */
async function fixInProgress(root: string): Promise<boolean> {
  const dir = join(root, '.zamu', 'fundi');
  const names = await readdir(dir).catch((): string[] => []);
  for (const name of names.filter((item) => item.endsWith(STARTED))) {
    if (!(await exists(join(dir, name.slice(0, -STARTED.length))))) return true;
  }
  return false;
}

async function waitForFix(root: string, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fixInProgress(root)) return true;
    await sleep(POLL_MS);
  }
  return false;
}

async function savedCheckpoints(night: string): Promise<Saved[]> {
  const dir = join(night, 'checkpoints');
  const names = await readdir(dir).catch((): string[] => []);
  const saved: Saved[] = [];
  for (const name of names.filter((item) => item.endsWith('.json'))) {
    const record = JSON.parse(await readFile(join(dir, name), 'utf8')) as { ticketId: string; attempt: number; finished?: unknown };
    saved.push({ ticket: record.ticketId, attempt: record.attempt, finished: record.finished !== undefined });
  }
  return saved;
}

async function readCalls(root: string): Promise<Call[]> {
  const raw = await readFile(join(root, 'stand-ins', 'calls.jsonl'), 'utf8').catch(() => '');
  return raw
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Call);
}

function countBy<T>(items: T[], key: (item: T) => string | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const name = key(item);
    if (name !== undefined) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

function repeatedSteps(events: ShiftEvent[]): Check {
  const finished = events.filter((event) => event.status === 'finished' && event.ticket !== undefined && event.step !== undefined);
  const counts = countBy(finished, (event) => `${event.ticket}|${event.attempt}|${event.step}`);
  const repeated = [...counts].filter(([, count]) => count > 1).map(([name]) => name);
  return {
    name: 'no finished step ran again',
    ok: counts.size > 0 && repeated.length === 0,
    detail: `${counts.size} finished steps, ${repeated.length} run twice${repeated.length > 0 ? `: ${repeated.join(', ')}` : ''}`,
  };
}

function onePullRequestEach(calls: Call[], branches: string[]): Check {
  const created = countBy(
    calls.filter((call) => call.op === 'pr create'),
    (call) => call.branch,
  );
  const wrong = branches.filter((branch) => created.get(branch) !== 1);
  return {
    name: 'each ticket has exactly one pull request',
    ok: branches.length > 0 && wrong.length === 0,
    detail: `${branches.length - wrong.length} of ${branches.length} branches have one pull request`,
  };
}

function atMostOneMerge(calls: Call[]): Check {
  const merged = countBy(
    calls.filter((call) => call.merged === true),
    (call) => call.branch,
  );
  const twice = [...merged].filter(([, count]) => count > 1).map(([name]) => name);
  return {
    name: 'each pull request is merged at most once',
    ok: twice.length === 0,
    detail: `${merged.size} merged, ${twice.length} merged twice`,
  };
}

function interruptedResumed(ledger: Ledger, interrupted: string[]): Check {
  const resumed = interrupted.filter((ticket) => ledger.restarts.some((restart) => restart.ticket === ticket));
  return {
    name: 'interrupted ticket went on from its saved step',
    ok: interrupted.length > 0 && resumed.length === interrupted.length,
    detail: interrupted.length === 0 ? 'no ticket was mid-fix when the plug was pulled' : `${resumed.length} of ${interrupted.length} resumed`,
  };
}

function everyTicketFinished(ledger: Ledger): Check {
  const open = ledger.tickets.filter((ticket) => ticket.status !== 'landed').map((ticket) => ticket.id);
  return {
    name: 'every ticket is finished',
    ok: ledger.finishedAt !== undefined && ledger.tickets.length > 0 && open.length === 0,
    detail: `${ledger.tickets.length - open.length} of ${ledger.tickets.length} landed${open.length > 0 ? `; open: ${open.join(', ')}` : ''}`,
  };
}

async function evidence(root: string, night: string, interrupted: string[], exitCode: number | undefined): Promise<Check[]> {
  const ledger = JSON.parse(await readFile(join(night, 'ledger.json'), 'utf8')) as Ledger;
  const events = await readEvents(night);
  const calls = await readCalls(root);
  const branches = ledger.tickets.map((ticket) => ticket.branch);
  return [
    repeatedSteps(events),
    onePullRequestEach(calls, branches),
    atMostOneMerge(calls),
    interruptedResumed(ledger, interrupted),
    everyTicketFinished(ledger),
    { name: 'the second run exits cleanly', ok: exitCode === 0, detail: `exit code ${exitCode ?? 'none (timed out)'}` },
  ];
}

function printSaved(out: (line: string) => void, saved: Saved[], events: ShiftEvent[]): void {
  out('What is saved on disk at the moment the plug is pulled:');
  for (const record of saved) {
    const steps = events.filter((event) => event.ticket === record.ticket && event.status === 'finished').map((event) => event.step);
    const state = record.finished ? 'finished' : 'in progress';
    out(`  ${record.ticket} attempt ${record.attempt}: ${state}; steps saved: ${steps.length > 0 ? steps.join(', ') : 'none'}`);
  }
}

function printChecks(out: (line: string) => void, checks: Check[]): void {
  out('');
  out('Evidence');
  for (const check of checks) out(`  ${check.ok ? 'PASS' : 'FAIL'}  ${check.name}: ${check.detail}`);
}

/** Runs the night, pulls the plug while a fix is in progress, starts the night again, and checks what it left on disk. */
export async function runPlugTest(root: string, out: (line: string) => void): Promise<PlugResult> {
  out(STAND_IN_NOTICE);
  out(`rehearsal folder: ${root}`);
  const first = startRun(root, '1');
  out('night started; waiting for a ticket to be in its fix step');
  if (!(await waitForFix(root, FIX_WAIT_MS))) {
    await killTree(first);
    const log = await readFile(join(root, 'run-1.log'), 'utf8').catch(() => '');
    const tail = log.trim().split('\n').slice(-5).join(' | ');
    return { root, ok: false, checks: [{ name: 'a fix step was reached', ok: false, detail: `no fix started within two minutes; run log: ${tail}` }] };
  }
  await killTree(first);
  await exitWithin(first, 30_000);
  const night = await nightDirOf(root);
  if (night === undefined) return { root, ok: false, checks: [{ name: 'the night was saved', ok: false, detail: 'no runs folder' }] };
  const saved = await savedCheckpoints(night);
  printSaved(out, saved, await readEvents(night));
  const interrupted = saved.filter((record) => !record.finished).map((record) => record.ticket);
  out('plug pulled; starting the night again');
  const second = startRun(root, '2');
  const exitCode = await exitWithin(second, FINISH_WAIT_MS);
  if (exitCode === undefined) await killTree(second);
  const checks = await evidence(root, night, interrupted, exitCode);
  printChecks(out, checks);
  return { root, ok: checks.every((check) => check.ok), checks };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = await mkdtemp(join(tmpdir(), 'zamu-plug-'));
  const result = await runPlugTest(root, (line) => console.log(line));
  console.log(result.ok ? `\nAll checks passed. Folder kept: ${root}` : `\nSome checks failed. Folder kept: ${root}`);
  if (!result.ok) process.exitCode = 1;
}
