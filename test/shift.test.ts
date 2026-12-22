import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLock, releaseLock } from '../src/shift-lock.ts';
import { runShift } from '../src/shift.ts';
import type { FundiResult } from '../src/tirion.ts';
import { APPROVE, CHANGE, CONFIG, OK_GATE, SEND_BACK, START, harness, issue, nightLedger, withDir } from './helpers/shift-harness.ts';


test('a night lands its tickets, patrols until the shift ends, and writes the report', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192'), issue('k2', 'S1116')] });
    const result = await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(result.finished, true);
    assert.deepEqual(ledger.tickets.map((ticket) => ticket.status), ['landed', 'landed']);
    assert.equal(h.state.fixes.length, 2);
    assert.equal(h.state.reports.length, 1);
    assert.ok(h.state.lines.some((line) => line.includes('patrol:')));
    assert.equal(existsSync(h.lockPath), false, 'the lock is released');
  });
});

test('a crash during submit resumes from the saved checkpoint and opens the pull request once', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')] });
    h.state.onOpen = () => {
      h.stop.abort();
      throw new Error('the process was killed');
    };
    const first = await runShift({ config: CONFIG, deps: h.deps });
    assert.equal(first.finished, false);
    assert.equal((await nightLedger(h.runsDir)).tickets[0]?.status, 'working');

    h.deps.stop = new AbortController().signal;
    const second = await runShift({ config: CONFIG, deps: h.deps });
    assert.equal(second.finished, true);
    assert.equal(h.state.fixes.length, 1, 'the fix ran once');
    assert.equal(h.state.opens, 1, 'the pull request was opened once');
    assert.ok(h.state.lines.some((line) => line.includes('picked up T-001 from step 4 of 7 (submit)')));
    assert.equal((await nightLedger(h.runsDir)).tickets[0]?.status, 'landed');
  });
});

test('a send back starts attempt 2 with the inspector reason as feedback', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')], answers: [SEND_BACK] });
    await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(ledger.tickets[0]?.status, 'landed');
    assert.equal(ledger.tickets[0]?.attempt, 2);
    assert.equal(h.state.fixes.length, 2);
    assert.match(String(h.state.fixes[1]?.feedback), /drop the mock/);
  });
});

test('a ticket parks after two failed attempts and the pull request is labelled', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')], answers: [SEND_BACK, SEND_BACK] });
    await runShift({ config: CONFIG, deps: h.deps });
    const ticket = (await nightLedger(h.runsDir)).tickets[0];
    assert.equal(ticket?.status, 'parked');
    assert.equal(h.state.fixes.length, 2);
    assert.ok(h.state.labels.includes('needs-you'));
    assert.ok(h.state.comments.some((body) => body.startsWith('Parked: after 2 attempts')));
  });
});

test('the spend cap stops new tickets once reached', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192'), issue('k2', 'S1116')], maxUsd: 2, cost: 3 });
    const result = await runShift({ config: { ...CONFIG, shift: { ...CONFIG.shift, maxUsd: 2 } }, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(result.finished, true);
    assert.deepEqual(ledger.tickets.map((ticket) => ticket.status), ['landed', 'todo']);
    assert.equal(h.state.fixes.length, 1);
    assert.ok(h.state.lines.some((line) => line.includes('spending cap')));
  });
});

test('a refusal waits and the work goes on once the model answers', async () => {
  await withDir(async (dir) => {
    const refused: FundiResult = { status: 'refused', session: 'r', omegaSession: 'r', costUsd: 0, summary: 'provider request failed: spending limit reached' };
    const h = harness(dir, { issues: [issue('k1', 'S1192')], fix: (call) => (call === 1 ? refused : { status: 'done', session: 's', omegaSession: 'o', costUsd: 0.25, summary: 'fixed' }) });
    await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(ledger.tickets[0]?.status, 'landed');
    assert.equal(ledger.tickets[0]?.attempt, 1, 'a refusal uses no attempt');
    assert.equal(h.state.fixes.length, 2);
    assert.equal(ledger.refusals?.minutes, 5);
    assert.ok(h.state.lines.some((line) => line.includes('trying again in 5 minutes')));
    assert.ok(h.state.lines.some((line) => line.includes('answers again after 5 minutes')));
  });
});

test('a refusal that lasts to the end of the shift leaves the ticket working for the next night', async () => {
  await withDir(async (dir) => {
    const refused: FundiResult = { status: 'refused', session: 'r', omegaSession: 'r', costUsd: 0, summary: 'provider request failed: spending limit reached' };
    const h = harness(dir, { issues: [issue('k1', 'S1192')], hours: 1, fix: () => refused });
    const result = await runShift({ config: { ...CONFIG, shift: { ...CONFIG.shift, hours: 1 } }, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.equal(result.finished, true);
    assert.equal(ledger.tickets[0]?.status, 'working');
    assert.ok(h.state.lines.some((line) => line.includes('still failing after 30 minutes')));
  });
});

test('patrol plans an issue that appears after the night began', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')], laterIssues: [issue('k2', 'S1116')] });
    await runShift({ config: CONFIG, deps: h.deps });
    const ledger = await nightLedger(h.runsDir);
    assert.deepEqual(ledger.tickets.map((ticket) => ticket.status), ['landed', 'landed']);
    assert.ok(h.state.lines.some((line) => line.includes('patrol: 2 open issues, 1 new')));
  });
});

test('a lock held by a live process stops the shift; one held by a dead process is taken over', async () => {
  await withDir(async (dir) => {
    const h = harness(dir, { issues: [issue('k1', 'S1192')] });
    await acquireLock(h.lockPath, { pid: 999, startedAt: '2027-01-01T19:00:00Z', isAlive: () => true });
    await assert.rejects(runShift({ config: CONFIG, deps: { ...h.deps, isAlive: () => true } }));
    assert.equal(h.state.fixes.length, 0);

    const result = await runShift({ config: CONFIG, deps: { ...h.deps, isAlive: () => false } });
    assert.equal(result.finished, true);
    assert.equal(h.state.fixes.length, 1);
  });
});
