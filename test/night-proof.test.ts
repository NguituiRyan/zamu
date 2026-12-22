import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Ledger, Ticket } from '../src/ledger.ts';
import { morningBody, morningTitle } from '../src/morning.ts';
import { createNightLog } from '../src/night-log.ts';
import { isModelWait } from '../src/refusal.ts';
import { readEvents } from '../src/report.ts';
import { isNetworkError } from '../src/shift-tickets.ts';

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'night-proof-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function providerError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

test('a spent, limited or overloaded model is waited out; other errors are not', () => {
  assert.equal(isModelWait(providerError(429, 'Model provider openai failed: rate limited')), true);
  assert.equal(isModelWait(providerError(529, 'Model provider anthropic failed: overloaded')), true);
  assert.equal(isModelWait(providerError(401, 'Model provider openai failed: bad key')), true);
  assert.equal(isModelWait(providerError(403, 'Model provider openai failed: forbidden')), true);
  assert.equal(isModelWait(providerError(400, 'Model provider openai failed: usage limits reached')), true);
  assert.equal(isModelWait(providerError(400, 'Model provider openai failed: bad request')), false);
  assert.equal(isModelWait(providerError(500, 'Model provider openai failed: server error')), false);
  assert.equal(isModelWait(new Error('Model provider openai failed: 429 rate limited')), true, 'flattened text');
  assert.equal(isModelWait(new TypeError('fetch failed')), true, 'no connection');
  assert.equal(isModelWait(new Error('the process was killed')), false);
});

test('network failures include dropped connections and git timeouts, but not a timed-out check', () => {
  assert.equal(isNetworkError('Could not resolve host: github.com'), true);
  assert.equal(isNetworkError('Connection was reset'), true);
  assert.equal(isNetworkError('HTTP 503 from the forge'), true);
  assert.equal(isNetworkError('git push timed out'), true);
  assert.equal(isNetworkError('gh pr view timed out'), true);
  assert.equal(isNetworkError('npm test timed out'), false);
  assert.equal(isNetworkError('checks failed: git timed out'), false);
});

test('readEvents skips a line a kill cut short and keeps the rest', async () => {
  await withDir(async (dir) => {
    const good = JSON.stringify({ at: '2026-01-01T00:00:00Z', who: 'system', text: 'ok' });
    await writeFile(join(dir, 'events.jsonl'), `${good}\n{"at":"2026-01-01T00:00:01Z","who":"sys`);
    const events = await readEvents(dir);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.text, 'ok');
  });
});

test('the log starts a new line after a cut-short last line', async () => {
  await withDir(async (dir) => {
    await writeFile(join(dir, 'events.jsonl'), '{"partial"');
    await writeFile(join(dir, 'night-shift.log'), 'half a line');
    const log = createNightLog({ dir, clock: () => new Date('2026-01-01T00:00:00Z') });
    await log.write('system', 'next');
    const events = await readFile(join(dir, 'events.jsonl'), 'utf8');
    assert.ok(events.split('\n').some((line) => line.includes('"text":"next"')), 'next event on its own line');
    const text = await readFile(join(dir, 'night-shift.log'), 'utf8');
    assert.ok(text.split('\n').some((line) => line.endsWith('| next')), 'next log line on its own line');
  });
});

function ticket(overrides: Partial<Ticket>): Ticket {
  return {
    id: 'T-001',
    rule: 'S1192',
    file: 'src/a.ts',
    issues: [],
    debtMinutes: 5,
    status: 'landed',
    attempt: 1,
    branch: 'zamu/T-001',
    costUsd: 0,
    tirionSessions: [],
    ...overrides,
  };
}

test('the morning pull request names what landed and what was parked', () => {
  const ledger: Ledger = {
    nightId: 'n1',
    startedAt: '2026-01-01T22:00:00Z',
    endsAt: '2026-01-02T06:00:00Z',
    restarts: [],
    costUsd: 0,
    tickets: [
      ticket({ id: 'T-001', status: 'landed', prUrl: 'https://example.test/pr/1' }),
      ticket({ id: 'T-002', status: 'parked', outcome: 'after 2 attempts', file: 'src/b.ts' }),
    ],
  };
  assert.equal(morningTitle(ledger), 'Night shift 2026-01-01: 1 fixes');
  const body = morningBody(ledger);
  assert.ok(body.includes('- T-001: S1192 in src/a.ts (https://example.test/pr/1)'));
  assert.ok(body.includes('- T-002 in src/b.ts: after 2 attempts'));
  assert.ok(body.includes('Zamu never merges this pull request'));
});
