import { spawn, type ChildProcess } from 'node:child_process';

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
const UNSAFE_FOR_CMD = /[\r\n\0%!"]/;

function quoteForCmd(arg: string): string {
  if (UNSAFE_FOR_CMD.test(arg)) {
    throw new Error('argument contains characters that cannot be passed safely through cmd.exe');
  }
  return `"${arg}"`;
}

// Decides how a command is launched. Only Windows npm/npx shims go through cmd.exe.
export function buildLaunch(command: string[], platform: NodeJS.Platform): Launch {
  const [program = '', ...args] = command;
  if (platform === 'win32' && WINDOWS_SHIMS.test(program)) {
    const line = command.map(quoteForCmd).join(' ');
    return {
      file: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/s', '/c', `"${line}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { file: program, args, windowsVerbatimArguments: false };
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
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

export function run(command: string[], options: ExecOptions): Promise<ExecResult> {
  const launch = buildLaunch(command, process.platform);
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
  const stop = (): void => killTree(child);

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
    options.signal?.removeEventListener('abort', onAbort);
  };

  child.on('error', (error) => {
    finish();
    reject(error);
  });
  child.on('close', (code) => {
    finish();
    resolve({ code, stdout, stderr, timedOut });
  });
}
