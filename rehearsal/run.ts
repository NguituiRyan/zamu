import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { main, type CliIo } from '../src/cli.ts';
import type { Env } from '../src/config.ts';
import { run as runProcess, type Exec } from '../src/exec.ts';
import { wireShift } from '../src/wire.ts';
import { scriptedProvider } from './model.ts';
import { ensureRehearsal } from './setup.ts';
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

/** Starts the night the way `zamu start` does, with the four stand-ins in place of the real services. */
export async function runRehearsal(root: string, out: (line: string) => void, err: (line: string) => void): Promise<number> {
  const paths = pathsFor(root);
  await ensureRehearsal(paths);
  const env: Env = { ...process.env, ANTHROPIC_API_KEY: 'rehearsal-stand-in', SONAR_TOKEN: 'rehearsal-stand-in' };
  const io: CliIo = {
    cwd: root,
    env,
    out,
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
  };
  out(STAND_IN_NOTICE);
  out(`rehearsal folder: ${root}`);
  return main(['start'], io);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runRehearsal(rehearsalRoot(), (line) => console.log(line), (line) => console.error(line)).then((code) => {
    process.exitCode = code;
  });
}
