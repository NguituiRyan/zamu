import { join } from 'node:path';
import { appendLine } from './files.ts';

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

function oneLine(text: string): string {
  return text.replace(/\s*\r?\n\s*/g, ' ').trim();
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

export function createNightLog({ dir, clock = () => new Date(), echo, secrets = [] }: NightLogOptions): NightLog {
  const textPath = join(dir, 'night-shift.log');
  const jsonPath = join(dir, 'events.jsonl');
  const hide = (text: string): string =>
    secrets.reduce((current, secret) => (secret === '' ? current : current.split(secret).join('[hidden]')), text);
  return {
    async write(who, text, data = {}) {
      const at = formatLocalTime(clock());
      const message = oneLine(text);
      const line = hide(`${at} | ${who.padEnd(9)} | ${message}`);
      await appendLine(textPath, line);
      await appendLine(jsonPath, JSON.stringify(redactDeep({ at, who, text: message, ...data }, hide)));
      echo?.(line);
    },
  };
}
