import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJsonIfExists } from './files.ts';
import type { ZamuConfig } from './config.ts';
import { createLedger, openLedger, STEPS, type LedgerStore, type Step } from './ledger.ts';
import type { ShiftDeps, ShiftRun } from './shift-run.ts';
import { checkpointPath } from './shift-tickets.ts';

export interface Night {
  dir: string;
  store: LedgerStore;
}

// The newest night that has not closed, if any. A night that closed is never resumed; one that ended but did not close is taken up for its closing steps.
export async function openNight(runsDir: string): Promise<Night | undefined> {
  const entries = await readdir(runsDir, { withFileTypes: true }).catch(() => []);
  let newest: Night | undefined;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(runsDir, entry.name);
    const store = await openLedger(dir);
    if (store === undefined || store.ledger().closedAt !== undefined) continue;
    if (newest === undefined || store.ledger().startedAt > newest.store.ledger().startedAt) newest = { dir, store };
  }
  return newest;
}

export function nightIdFor(startedAt: Date): string {
  return `night-${startedAt.toISOString().replace(/[:.]/g, '-')}`;
}

// The SonarQube figures now; undefined when SonarQube cannot be read, so the night still starts.
async function readBaseline(deps: ShiftDeps): Promise<{ issues: number; debtMinutes: number; coverage: number } | undefined> {
  try {
    const totals = await deps.sonar.totals();
    return { issues: totals.issues, debtMinutes: totals.debtMinutes, coverage: totals.coverage };
  } catch {
    return undefined;
  }
}

// Starts a night with the Sonar baseline on record.
export async function createNight(deps: ShiftDeps, config: ZamuConfig, startedAt: Date): Promise<Night> {
  const nightId = deps.nightId ?? nightIdFor(startedAt);
  const dir = join(deps.runsDir, nightId);
  await mkdir(dir, { recursive: true });
  const baseline = await readBaseline(deps);
  const endsAt = new Date(startedAt.getTime() + config.shift.hours * 3_600_000).toISOString();
  const store = await createLedger(dir, {
    nightId,
    startedAt: startedAt.toISOString(),
    endsAt,
    restarts: [],
    costUsd: 0,
    tickets: [],
    baseline,
    latest: baseline,
    seenKeys: [],
  });
  return { dir, store };
}

function completedSteps(raw: unknown): string[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const checkpoint = (raw as { checkpoint?: unknown }).checkpoint;
  if (typeof checkpoint !== 'object' || checkpoint === null) return [];
  const ids = (checkpoint as { completedNodeIds?: unknown }).completedNodeIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

// Logs where a resumed night picks up and records the restart in the ledger.
export async function noteRestart(run: ShiftRun): Promise<void> {
  const at = run.deps.clock().toISOString();
  const ticket = run.store.ledger().tickets.find((item) => item.status === 'working');
  if (ticket === undefined) {
    await run.store.update((draft) => draft.restarts.push({ at }));
    await run.log.write('system', 'picked up the night; no ticket was in progress');
    return;
  }
  const saved = await readJsonIfExists(checkpointPath(run.dir, ticket, ticket.attempt));
  const done = completedSteps(saved);
  const found = STEPS.findIndex((step) => !done.includes(step));
  const index = found === -1 ? STEPS.length - 1 : found;
  const step: Step = STEPS[index] ?? 'land';
  await run.store.update((draft) => draft.restarts.push({ at, ticket: ticket.id, step }));
  await run.log.write('system', `picked up ${ticket.id} from step ${index + 1} of ${STEPS.length} (${step})`);
}
