import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLedger, openLedger } from '../src/ledger.ts';
import type { Ledger, Ticket } from '../src/ledger.ts';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-ledger-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeTicket(id: string, overrides: Partial<Ticket> = {}): Ticket {
  return {
    id,
    rule: 'typescript:S1116',
    file: 'src/a.ts',
    issues: [{ key: 'AX-1', line: 4, message: 'Remove this empty statement.' }],
    debtMinutes: 5,
    status: 'todo',
    attempt: 0,
    branch: `zamu/${id}`,
    costUsd: 0,
    tirionSessions: [],
    ...overrides,
  };
}

function makeLedger(tickets: Ticket[]): Ledger {
  return {
    nightId: 'night-1',
    startedAt: '2026-12-22T18:00:00+03:00',
    endsAt: '2026-12-23T01:00:00+03:00',
    restarts: [],
    costUsd: 0,
    tickets,
  };
}

test('openLedger returns undefined when no ledger is saved yet', async () => {
  await withTempDir(async (dir) => {
    assert.equal(await openLedger(dir), undefined);
  });
});

test('createLedger then openLedger round-trips and leaves no temp files', async () => {
  await withTempDir(async (dir) => {
    await createLedger(dir, makeLedger([makeTicket('T-007')]));
    const reopened = await openLedger(dir);
    assert.deepEqual(reopened?.ticket('T-007'), makeTicket('T-007'));
    assert.deepEqual(await readdir(dir), ['ledger.json']);
  });
});

test('openLedger refuses a file that is not a ledger', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'ledger.json'), '{"x":1}', 'utf8');
    await assert.rejects(openLedger(dir), /is not a ledger/);
  });
});

test('update saves the change to disk and returns the new ledger', async () => {
  await withTempDir(async (dir) => {
    const store = await createLedger(dir, makeLedger([makeTicket('T-001')]));
    const updated = await store.update((draft) => {
      const first = draft.tickets[0];
      if (first !== undefined) first.status = 'working';
    });
    assert.equal(updated.tickets[0]?.status, 'working');
    assert.equal((await openLedger(dir))?.ticket('T-001')?.status, 'working');
  });
});

test('a failed update leaves the store and the saved file unchanged', async () => {
  await withTempDir(async (dir) => {
    const store = await createLedger(dir, makeLedger([makeTicket('T-001')]));
    await assert.rejects(
      store.update(() => {
        throw new Error('boom');
      }),
      /boom/,
    );
    assert.equal(store.ticket('T-001')?.status, 'todo');
    assert.equal((await openLedger(dir))?.ticket('T-001')?.status, 'todo');
  });
});

test('nextTicket returns a working ticket first, then the first todo', async () => {
  await withTempDir(async (dir) => {
    const store = await createLedger(
      dir,
      makeLedger([
        makeTicket('T-1', { status: 'landed' }),
        makeTicket('T-2'),
        makeTicket('T-3', { status: 'working' }),
        makeTicket('T-4'),
      ]),
    );
    assert.equal(store.nextTicket()?.id, 'T-3');
    await store.update((draft) => {
      const third = draft.tickets[2];
      if (third !== undefined) third.status = 'skipped';
    });
    assert.equal(store.nextTicket()?.id, 'T-2');
  });
});

test('nextTicket returns undefined when nothing is left to do', async () => {
  await withTempDir(async (dir) => {
    const store = await createLedger(dir, makeLedger([makeTicket('T-1', { status: 'parked' })]));
    assert.equal(store.nextTicket(), undefined);
  });
});

test('ticket returns the ticket by id or undefined when unknown', async () => {
  await withTempDir(async (dir) => {
    const store = await createLedger(dir, makeLedger([makeTicket('T-1')]));
    assert.equal(store.ticket('T-1')?.id, 'T-1');
    assert.equal(store.ticket('T-9'), undefined);
  });
});
