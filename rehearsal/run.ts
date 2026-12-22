import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { main, type CliIo } from '../src/cli.ts';
import type { Env } from '../src/config.ts';
import { run as runProcess, type Exec } from '../src/exec.ts';
import { wireShift } from '../src/wire.ts';
import { checkTirion } from '../src/tirion.ts';
import { readEvents, type ShiftEvent } from '../src/report.ts';
import { scriptedProvider } from './model.ts';
import { ensureRehearsal, PRACTICE_HOURS } from './setup.ts';
import {
  bareGit,
  gitHubStandIn,
  pathsFor,
  ROOT_ENV,
  sonarStandIn,
  STAND_IN_NOTICE,
  type Paths,
  type RawIssue,
} from './stand-ins.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE_TIRION = join(HERE, 'fake-tirion.mjs');
const ISSUES_FILE = join(HERE, 'sonar-issues.json');

/** The folder a person's run lives in. `npm run plug-test` sets its own, so its evidence is never mixed with this one. */
export function rehearsalRoot(): string {
  const set = process.env[ROOT_ENV];
  return resolve(set !== undefined && set !== '' ? set : join(tmpdir(), 'zamu-rehearsal'));
}

/** `gh` goes to the GitHub stand-in; git runs as is, against the bare repo the night is given as its repo URL. */
function rehearsalExec(paths: Paths): Exec {
  const git = bareGit(paths);
  const gh = gitHubStandIn(paths, git);
  return (command, options) => (command[0] === 'gh' ? gh(command.slice(1)) : runProcess(command, options));
}

async function rehearsalTransport(paths: Paths): Promise<typeof fetch> {
  const issues = JSON.parse(await readFile(ISSUES_FILE, 'utf8')) as RawIssue[];
  return sonarStandIn(paths, bareGit(paths), issues) as typeof fetch;
}

const PRACTICE_POLL_MS = 1000;

function lastIndexWhere(events: ShiftEvent[], test: (event: ShiftEvent) => boolean): number {
  for (let index = events.length - 1; index >= 0; index--) {
    if (test(events[index] as ShiftEvent)) return index;
  }
  return -1;
}

/** True once every ticket is landed or parked and a patrol after the last ticket event found nothing new. */
async function nightSettled(root: string): Promise<boolean> {
  const names = await readdir(join(root, 'runs')).catch((): string[] => []);
  const first = names[0];
  if (first === undefined) return false;
  const night = join(root, 'runs', first);
  const raw = await readFile(join(night, 'ledger.json'), 'utf8').catch(() => '{"tickets":[]}');
  const { tickets } = JSON.parse(raw) as { tickets: { status: string }[] };
  if (tickets.length === 0 || tickets.some((ticket) => ticket.status !== 'landed' && ticket.status !== 'parked')) return false;
  const events = await readEvents(night);
  const lastTicket = lastIndexWhere(events, (event) => event.ticket !== undefined);
  const lastPatrol = lastIndexWhere(events, (event) => event.text.startsWith('patrol:'));
  return lastPatrol > lastTicket && !(events[lastPatrol] as ShiftEvent).text.includes(' new');
}

/** Starts the night the way `zamu start` does, with the four stand-ins in place of the real services. */
export async function runRehearsal(root: string, out: (line: string) => void, err: (line: string) => void): Promise<number> {
  const paths = pathsFor(root);
  await ensureRehearsal(paths);
  const env: Env = { ...process.env, ANTHROPIC_API_KEY: 'rehearsal-stand-in', SONAR_TOKEN: 'rehearsal-stand-in' };
  // Real time until the night has settled; after that, the real time plus the practice night's length, so the shift ends by its own clock.
  let offsetMs = 0;
  const io: CliIo = {
    cwd: root,
    env,
    out,
    clock: () => new Date(Date.now() + offsetMs),
    err,
    exec: rehearsalExec(paths),
    transport: await rehearsalTransport(paths),
    wire: (input) =>
      wireShift({
        ...input,
        repoUrl: paths.bare,
        provider: scriptedProvider(),
        launchPrefix: [FAKE_TIRION],
      }),
    startTirion: (config) => checkTirion({ config: config.tirion, env, launchPrefix: [FAKE_TIRION] }),
  };
  out(STAND_IN_NOTICE);
  out(`rehearsal folder: ${root}`);
  const poll = setInterval(() => {
    // A file that is being written at this moment is simply read again a second later.
    const settled = nightSettled(root).catch(() => false);
    void settled.then((done) => {
      if (done && offsetMs === 0) offsetMs = PRACTICE_HOURS * 3600_000;
    });
  }, PRACTICE_POLL_MS);
  try {
    return await main(['start'], io);
  } finally {
    clearInterval(poll);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runRehearsal(rehearsalRoot(), (line) => console.log(line), (line) => console.error(line)).then((code) => {
    process.exitCode = code;
  });
}
