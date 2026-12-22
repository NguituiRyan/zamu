import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { appendLine } from './files.ts';
import { oneLine } from './text.ts';

export type Clock = () => Date;

export interface NightLog {
  write(who: string, text: string, data?: Record<string, unknown>): Promise<void>;
}

export interface NightLogOptions {
  dir: string;
  clock?: Clock;
  echo?: (line: string) => void;
  secrets?: readonly string[];
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

export function formatLocalTime(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  const absolute = Math.abs(offset);
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return `${day}T${clock}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function redactDeep(value: unknown, hide: (text: string) => string): unknown {
  if (typeof value === 'string') return hide(value);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, hide));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item, hide)]));
  }
  return value;
}

// A kill can cut the last line of a log short. Starting a new line first keeps the next event on its own line.
async function startOnNewLine(path: string): Promise<void> {
  const text = await readFile(path, 'utf8').catch(() => '');
  if (text !== '' && !text.endsWith('\n')) await appendFile(path, '\n', 'utf8');
}

export function createNightLog({ dir, clock = () => new Date(), echo, secrets = [] }: NightLogOptions): NightLog {
  const textPath = join(dir, 'night-shift.log');
  const jsonPath = join(dir, 'events.jsonl');
  const hide = (text: string): string =>
    secrets.reduce((current, secret) => (secret === '' ? current : current.split(secret).join('[hidden]')), text);
  let started = false;
  return {
    async write(who, text, data = {}) {
      if (!started) {
        await startOnNewLine(textPath);
        await startOnNewLine(jsonPath);
        started = true;
      }
      const at = formatLocalTime(clock());
      const message = oneLine(text);
      const line = hide(`${at} | ${who.padEnd(9)} | ${message}`);
      await appendLine(textPath, line);
      await appendLine(jsonPath, JSON.stringify(redactDeep({ at, who, text: message, ...data }, hide)));
      echo?.(line);
    },
  };
}
