import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { posix, win32 } from 'node:path';

type Env = Readonly<Record<string, string | undefined>>;

export interface ExecOptions {
  cwd: string;
  env?: Readonly<Record<string, string | undefined>>;
  input?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type Exec = (command: string[], options: ExecOptions) => Promise<ExecResult>;

export interface Launch {
  file: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

const WINDOWS_SHIMS = /^(npm|npx)(\.cmd)?$/i;
// After a kill or the command's own exit, the result is given this long later even if the pipes stay open.
export const GIVE_UP_MS = 10_000;
const UNSAFE_FOR_CMD = /[\r\n\0%!"]/;

function quoteForCmd(arg: string): string {
  if (UNSAFE_FOR_CMD.test(arg)) {
    throw new Error('argument contains characters that cannot be passed safely through cmd.exe');
  }
  return `"${arg}"`;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

// The file names a program may have on this platform: Windows tries the PATHEXT extensions.
function candidateNames(program: string, env: Env, platform: NodeJS.Platform): string[] {
  if (platform !== 'win32' || win32.extname(program) !== '') return [program];
  const extensions = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((ext) => ext !== '');
  return extensions.map((ext) => `${program}${ext}`);
}

// Resolves a program once to an absolute path. Only absolute PATH entries are searched, so a relative
// entry such as '.' can never supply the program.
export function resolveProgram(program: string, env: Env, platform: NodeJS.Platform): string {
  const paths = platform === 'win32' ? win32 : posix;
  if (paths.isAbsolute(program)) return program;
  const pathValue = env.PATH ?? env.Path ?? process.env.PATH ?? process.env.Path ?? '';
  const dirs = pathValue.split(paths.delimiter).filter((dir) => dir !== '' && paths.isAbsolute(dir));
  const names = candidateNames(program, env, platform);
  for (const dir of dirs) {
    for (const name of names) {
      const file = paths.join(dir, name);
      if (isFile(file)) return file;
    }
  }
  throw new Error(`${program} was not found on PATH`);
}

// Decides how a command is launched. Only Windows npm/npx shims go through cmd.exe.
export function buildLaunch(command: string[], platform: NodeJS.Platform): Launch {
  const [program = '', ...args] = command;
  if (platform === 'win32' && WINDOWS_SHIMS.test(win32.basename(program))) {
    const line = command.map(quoteForCmd).join(' ');
    return {
      file: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/s', '/c', `"${line}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { file: program, args, windowsVerbatimArguments: false };
}

// taskkill by its absolute path under SystemRoot, so a PATH entry can never supply another program.
export function taskkillPath(env: Env = process.env): string {
  return win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    const killer = spawn(taskkillPath(), ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const fallback = (): void => {
      child.kill();
    };
    killer.on('error', fallback);
    killer.on('exit', (code) => {
      if (code !== 0) fallback();
    });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

export async function run(command: string[], options: ExecOptions): Promise<ExecResult> {
  const [program = '', ...args] = command;
  const file = resolveProgram(program, options.env ?? process.env, process.platform);
  const launch = buildLaunch([file, ...args], process.platform);
  return new Promise<ExecResult>((resolve, reject) => {
    const child = spawn(launch.file, launch.args, {
      cwd: options.cwd,
      env: options.env ? { ...options.env } : process.env,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    collect(child, options, resolve, reject);
  });
}

function collect(
  child: ChildProcess,
  options: ExecOptions,
  resolve: (result: ExecResult) => void,
  reject: (error: Error) => void,
): void {
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  let exitCode: number | null = null;
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const stop = (): void => {
    armGiveUp();
    killTree(child);
  };

  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  child.stdin?.on('error', () => undefined);
  child.stdin?.end(options.input ?? '');

  const timer =
    options.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          stop();
        }, options.timeoutMs);

  const onAbort = (): void => stop();
  if (options.signal?.aborted) stop();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  const finish = (): void => {
    if (timer) clearTimeout(timer);
    if (giveUp) clearTimeout(giveUp);
    options.signal?.removeEventListener('abort', onAbort);
  };
  const settle = (code: number | null): void => {
    if (settled) return;
    settled = true;
    finish();
    resolve({ code, stdout, stderr, timedOut });
  };
  // The pipes are dropped and the child is let go, so a process that outlived the kill cannot hold the result.
  const armGiveUp = (): void => {
    if (giveUp !== undefined || settled) return;
    giveUp = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.stdin?.destroy();
      child.unref();
      settle(exitCode);
    }, GIVE_UP_MS);
  };

  child.on('error', (error) => {
    finish();
    reject(error);
  });
  child.on('exit', (code) => {
    exitCode = code;
    armGiveUp();
  });
  child.on('close', (code) => settle(code));
}
