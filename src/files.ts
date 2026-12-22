import { appendFile, mkdir, readFile, rename as renameFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { randomUUID } from 'node:crypto';

const RETRYABLE = new Set(['EPERM', 'EBUSY']);
// Pauses between tries of a file Windows holds: they grow from 20 ms, never longer than one second, and the tries
// stop once the pauses would total more than about ten seconds.
const RETRY_BUDGET_MS = 10_000;

function retryPauses(): number[] {
  const pauses: number[] = [];
  let total = 0;
  let next = 20;
  while (total + next <= RETRY_BUDGET_MS) {
    pauses.push(next);
    total += next;
    next = Math.min(next * 2, 1000);
  }
  return pauses;
}

const RETRY_PAUSES_MS = retryPauses();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryable(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code !== undefined && RETRYABLE.has(code);
}

export interface RenameOptions {
  rename?: (from: string, to: string) => Promise<void>;
  pause?: (ms: number) => Promise<void>;
}

// Runs an operation again while Windows holds the file (EPERM or EBUSY), pausing between the tries; any other error is thrown at once.
async function retryHeld<T>(attempt: () => Promise<T>, pause: (ms: number) => Promise<void>): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      const pauseMs = RETRY_PAUSES_MS[tries];
      if (!isRetryable(error) || pauseMs === undefined) throw error;
      await pause(pauseMs);
    }
  }
}

// Windows can hold a file open for a moment (EPERM or EBUSY); the rename is retried with growing pauses.
export async function renameWithRetry(from: string, to: string, options: RenameOptions = {}): Promise<void> {
  const rename = options.rename ?? renameFile;
  const pause = options.pause ?? sleep;
  await retryHeld(() => rename(from, to), pause);
}

export async function writeFileAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, text, 'utf8');
    await renameWithRetry(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export async function readJsonIfExists(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  return JSON.parse(text) as unknown;
}

export interface AppendOptions {
  append?: (path: string, text: string) => Promise<void>;
  pause?: (ms: number) => Promise<void>;
}

// A line is appended again when Windows holds the log for a moment, as a rename is.
export async function appendLine(path: string, line: string, options: AppendOptions = {}): Promise<void> {
  const append = options.append ?? ((file: string, text: string) => appendFile(file, text, 'utf8'));
  const pause = options.pause ?? sleep;
  await mkdir(dirname(path), { recursive: true });
  await retryHeld(() => append(path, `${line}\n`), pause);
}
