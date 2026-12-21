import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNightLog, formatLocalTime } from '../src/night-log.ts';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-nightlog-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const WHEN = new Date(2025, 0, 2, 3, 4, 5);

test('formatLocalTime writes date, time and a numeric offset', () => {
  assert.match(formatLocalTime(WHEN), /^2025-01-02T03:04:05[+-]\d{2}:\d{2}$/);
});

test('write appends a padded line to the log and one JSON object to events.jsonl', async () => {
  await withTempDir(async (dir) => {
    const log = createNightLog({ dir, clock: () => WHEN });
    await log.write('Zamu', 'picked up T-007', { ticket: 'T-007' });
    const time = formatLocalTime(WHEN);
    assert.equal(
      await readFile(join(dir, 'night-shift.log'), 'utf8'),
      `${time} | ${'Zamu'.padEnd(9)} | picked up T-007\n`,
    );
    const json = JSON.parse((await readFile(join(dir, 'events.jsonl'), 'utf8')).trim()) as unknown;
    assert.deepEqual(json, { at: time, who: 'Zamu', text: 'picked up T-007', ticket: 'T-007' });
  });
});

test('write keeps a multi-line message on a single log line', async () => {
  await withTempDir(async (dir) => {
    const log = createNightLog({ dir, clock: () => WHEN });
    await log.write('Fundi', 'first line\nsecond line\r\n');
    const lines = (await readFile(join(dir, 'night-shift.log'), 'utf8')).trim().split('\n');
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /\| Fundi {5}\| first line second line$/);
  });
});

test('write replaces each secret with [hidden] in both files, including data', async () => {
  await withTempDir(async (dir) => {
    const log = createNightLog({ dir, clock: () => WHEN, secrets: ['sq-secret-123'] });
    await log.write('Gate', 'token sq-secret-123 used', { command: 'sonar sq-secret-123' });
    const text = await readFile(join(dir, 'night-shift.log'), 'utf8');
    const json = await readFile(join(dir, 'events.jsonl'), 'utf8');
    assert.doesNotMatch(text, /sq-secret-123/);
    assert.doesNotMatch(json, /sq-secret-123/);
    assert.match(text, /token \[hidden\] used/);
    assert.match(json, /sonar \[hidden\]/);
  });
});

test('write passes each redacted log line to echo', async () => {
  await withTempDir(async (dir) => {
    const lines: string[] = [];
    const log = createNightLog({ dir, clock: () => WHEN, echo: (line) => lines.push(line) });
    await log.write('Fundi', 'hi');
    assert.deepEqual(lines, [`${formatLocalTime(WHEN)} | ${'Fundi'.padEnd(9)} | hi`]);
  });
});
