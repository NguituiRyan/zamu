import { join } from 'node:path';
import { readJsonIfExists, writeFileAtomic } from './files.ts';

export const STEPS = ['prepare', 'fix', 'check', 'submit', 'gate', 'inspect', 'land'] as const;
export type Step = (typeof STEPS)[number];
export type TicketStatus = 'todo' | 'working' | 'landed' | 'parked' | 'skipped';

export interface Ticket {
  id: string;
  // An old ledger has no kind: it means 'issue'.
  kind?: 'issue' | 'tests';
  // For a tests ticket: the one test file the Fundi may write.
  testFile?: string;
  // For a tests ticket: the uncovered lines it must run, the total it had to cover, and how many now run.
  untested?: { lines: number[]; toCover: number; covered?: number };
  rule: string;
  ruleName?: string;
  file: string;
  issues: { key: string; line?: number; message: string }[];
  debtMinutes: number;
  hint?: string;
  status: TicketStatus;
  attempt: number;
  branch: string;
  pr?: number;
  prUrl?: string;
  costUsd: number;
  tirionSessions: string[];
  outcome?: string;
  startedAt?: string;
  finishedAt?: string;
}

// The pull request from the night branch into the default branch, opened for the morning.
export interface MorningPullRequest {
  number: number;
  url: string;
}

export interface Ledger {
  nightId: string;
  startedAt: string;
  endsAt: string;
  finishedAt?: string;
  // Saved after the report is written; a night that has finishedAt but no closedAt is closed again on resume.
  closedAt?: string;
  restarts: { at: string; ticket?: string; step?: Step }[];
  costUsd: number;
  tickets: Ticket[];
  baseline?: { issues: number; debtMinutes: number; coverage?: number };
  latest?: { issues: number; debtMinutes: number; coverage?: number };
  // Issue keys already planned or shown to the scout, so a patrol plans only what is new.
  seenKeys?: string[];
  // Minutes spent waiting for the model to answer again, and the last refusal's reason.
  refusals?: { minutes: number; reason: string };
  // The largest cost Tirion has reported for each session, so a resumed session is booked only for what is new.
  sessionCosts?: Record<string, number>;
  // When the spending cap was first reached; the shift goes on without tickets or model calls after it.
  capReachedAt?: string;
  morningPullRequest?: MorningPullRequest;
}

export interface LedgerStore {
  update(change: (draft: Ledger) => void): Promise<Ledger>;
  nextTicket(): Ticket | undefined;
  ticket(id: string): Ticket | undefined;
  ledger(): Ledger;
}

function ledgerPath(dir: string): string {
  return join(dir, 'ledger.json');
}

async function save(dir: string, ledger: Ledger): Promise<void> {
  await writeFileAtomic(ledgerPath(dir), `${JSON.stringify(ledger, null, 2)}\n`);
}

function isLedger(value: unknown): value is Ledger {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<Ledger>).nightId === 'string' &&
    Array.isArray((value as Partial<Ledger>).tickets)
  );
}

function storeFor(dir: string, initial: Ledger): LedgerStore {
  let current = initial;
  return {
    async update(change) {
      const draft = structuredClone(current);
      change(draft);
      await save(dir, draft);
      current = draft;
      return current;
    },
    nextTicket() {
      return current.tickets.find((ticket) => ticket.status === 'working') ?? current.tickets.find((ticket) => ticket.status === 'todo');
    },
    ticket(id) {
      return current.tickets.find((ticket) => ticket.id === id);
    },
    ledger() {
      return current;
    },
  };
}

export async function openLedger(dir: string): Promise<LedgerStore | undefined> {
  const raw = await readJsonIfExists(ledgerPath(dir));
  if (raw === undefined) return undefined;
  if (!isLedger(raw)) throw new Error(`${ledgerPath(dir)} is not a ledger`);
  return storeFor(dir, raw);
}

export async function createLedger(dir: string, init: Ledger): Promise<LedgerStore> {
  const copy = structuredClone(init);
  await save(dir, copy);
  return storeFor(dir, copy);
}
