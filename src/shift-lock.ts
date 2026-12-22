import { rm } from 'node:fs/promises';
import { readJsonIfExists, writeFileAtomic } from './files.ts';

interface Held {
  pid: number;
  startedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A lock that cannot be read, or names no process, counts as no lock.
async function readLock(path: string): Promise<Held | undefined> {
  const raw = await readJsonIfExists(path);
  if (!isRecord(raw) || typeof raw.pid !== 'number' || typeof raw.startedAt !== 'string') return undefined;
  return { pid: raw.pid, startedAt: raw.startedAt };
}

// Thrown when a live process holds the shift lock.
export class ShiftLockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShiftLockedError';
  }
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface AcquireOptions {
  pid: number;
  startedAt: string;
  isAlive: (pid: number) => boolean;
}

// Takes the shift lock unless a live process holds it. A lock left by a dead process is taken over.
export async function acquireLock(path: string, options: AcquireOptions): Promise<void> {
  const held = await readLock(path);
  if (held !== undefined && held.pid !== options.pid && options.isAlive(held.pid)) {
    throw new ShiftLockedError(`zamu is already running (pid ${held.pid}, since ${held.startedAt}); its lock is ${path}`);
  }
  await writeFileAtomic(path, `${JSON.stringify({ pid: options.pid, startedAt: options.startedAt })}\n`);
}

// Removes the lock only when this process still holds it.
export async function releaseLock(path: string, pid: number): Promise<void> {
  const held = await readLock(path);
  if (held?.pid === pid) await rm(path, { force: true });
}
