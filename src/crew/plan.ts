import { matchesGlob } from 'node:path';
import type { ZamuConfig } from '../config.ts';
import type { Ticket } from '../ledger.ts';
import { isModelWait, isRefusal } from '../refusal.ts';
import { trimEdgeDashes } from '../text.ts';
import type { SonarIssue } from '../sonar.ts';

export const MAX_GROUP_ISSUES = 6;

// Thrown when planning must stop before the scout answers: the shift is stopping, over, or at its spending cap.
export class PlanStopped extends Error {}

// The scout reads the groups in batches of this many, so one answer is never cut off.
export const SCOUT_BATCH = 25;

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const DECLARATION_FILE = /\.d\.[cm]?ts$/;

export interface IssueGroup {
  id: string;
  n: number;
  file: string;
  rule: string;
  count: number;
  debtMinutes: number;
  messages: string[];
  issues: SonarIssue[];
}

export interface ScoutPick {
  n: number;
  risk: 'low' | 'medium' | 'high';
  hint: string;
}

export interface ScoutAnswer {
  picks: ScoutPick[];
}

export interface PlanOptions {
  nightId: string;
  issues: readonly SonarIssue[];
  config: ZamuConfig;
  // Asks the scout to pick a batch of groups. The answer is checked here, so any shape is accepted.
  ask: (groups: readonly IssueGroup[]) => Promise<unknown>;
  // Called once for each batch whose answer was unusable or whose call failed; that batch goes by debt.
  onFallback?: (reason: string) => void;
  // The number of the first ticket. A patrol continues the night's numbering.
  startAt?: number;
}

interface Choice {
  group: IssueGroup;
  hint: string | undefined;
  // Undefined for a group the scout did not pick.
  risk?: 'low' | 'medium';
}

function compare(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function normalisePath(path: string): string {
  return path.replace(/\\/g, '/');
}

function isSourceFile(path: string): boolean {
  return SOURCE_FILE.test(path) && !DECLARATION_FILE.test(path);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function slug(text: string): string {
  return trimEdgeDashes(text.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
}

// Groups issues by rule and file. Hands-off files and non-source files are dropped, and so are
// groups with more than MAX_GROUP_ISSUES issues. Ids come from rule and file, so they do not
// change when other groups change; n is the position in the sorted list the scout reads.
export function groupIssues(issues: readonly SonarIssue[], config: ZamuConfig): IssueGroup[] {
  const groups = new Map<string, { rule: string; file: string; issues: SonarIssue[] }>();
  for (const issue of issues) {
    const file = normalisePath(issue.file);
    if (!isSourceFile(file)) continue;
    if (config.limits.handsOff.some((pattern) => matchesGlob(file, pattern))) continue;
    const key = JSON.stringify([issue.rule, file]);
    const group = groups.get(key) ?? { rule: issue.rule, file, issues: [] };
    group.issues.push(issue);
    groups.set(key, group);
  }

  const kept = [...groups.values()]
    .filter((group) => group.issues.length <= MAX_GROUP_ISSUES)
    .sort((a, b) => compare(a.file, b.file) || compare(a.rule, b.rule));

  return kept.map((group, index) => ({
    id: `${group.rule}@${group.file}`,
    n: index + 1,
    file: group.file,
    rule: group.rule,
    count: group.issues.length,
    debtMinutes: group.issues.reduce((sum, issue) => sum + issue.debtMinutes, 0),
    messages: [...new Set(group.issues.map((issue) => issue.message))],
    issues: group.issues,
  }));
}

function toChoice(pick: unknown, groups: readonly IssueGroup[]): Choice | undefined {
  if (!isRecord(pick)) return undefined;
  const group = groups.find((candidate) => candidate.n === pick.n);
  if (!group) return undefined;
  // High-risk groups are left for a person, so only low and medium are kept.
  const risk = pick.risk;
  if (risk !== 'low' && risk !== 'medium') return undefined;
  return { group, hint: typeof pick.hint === 'string' ? pick.hint : undefined, risk };
}

// Returns the scout's choices in its order, or undefined when the answer is unusable: not an
// object with a picks list, or a non-empty list where no entry is valid.
function readPicks(answer: unknown, groups: readonly IssueGroup[]): Choice[] | undefined {
  if (!isRecord(answer) || !Array.isArray(answer.picks)) return undefined;
  const picks: unknown[] = answer.picks;
  const chosen: Choice[] = [];
  const seen = new Set<number>();
  for (const pick of picks) {
    const choice = toChoice(pick, groups);
    if (!choice || seen.has(choice.group.n)) continue;
    seen.add(choice.group.n);
    chosen.push(choice);
  }
  if (picks.length > 0 && chosen.length === 0) return undefined;
  return chosen;
}

function byDebt(groups: readonly IssueGroup[]): Choice[] {
  return [...groups]
    .sort((a, b) => b.debtMinutes - a.debtMinutes || compare(a.id, b.id))
    .map((group) => ({ group, hint: undefined }));
}

interface ScoutReply {
  answer: unknown;
  error?: string;
}

async function askScout(ask: PlanOptions['ask'], groups: readonly IssueGroup[]): Promise<ScoutReply> {
  try {
    return { answer: await ask(groups) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A refused model call is not a bad answer: it is thrown so the shift waits and asks again.
    if (error instanceof PlanStopped || isRefusal(message) || isModelWait(error)) throw error;
    // Any other failed call is reported as a fallback, so the plan still gets built.
    return { answer: undefined, error: message };
  }
}

function ticketFor(nightId: string, number: number, choice: Choice): Ticket {
  const id = `T-${String(number).padStart(3, '0')}`;
  const { group } = choice;
  return {
    id,
    rule: group.rule,
    file: group.file,
    issues: group.issues.map((issue) =>
      issue.line === undefined
        ? { key: issue.key, message: issue.message }
        : { key: issue.key, line: issue.line, message: issue.message },
    ),
    debtMinutes: group.debtMinutes,
    ...(choice.hint ? { hint: choice.hint } : {}),
    status: 'todo',
    attempt: 0,
    branch: `zamu/${nightId}/${id.toLowerCase()}-${slug(group.rule)}-${slug(group.file)}`,
    costUsd: 0,
    tirionSessions: [],
  };
}

function batches(groups: readonly IssueGroup[]): IssueGroup[][] {
  const out: IssueGroup[][] = [];
  for (let start = 0; start < groups.length; start += SCOUT_BATCH) {
    out.push(groups.slice(start, start + SCOUT_BATCH));
  }
  return out;
}

// Asks the scout about one batch. Returns undefined when the batch needs the fallback, and says why.
async function scoutBatch(
  options: PlanOptions,
  batch: readonly IssueGroup[],
  number: number,
): Promise<Choice[] | undefined> {
  const reply = await askScout(options.ask, batch);
  if (reply.error !== undefined) {
    options.onFallback?.(`batch ${number}: the scout call failed (${reply.error})`);
    return undefined;
  }
  const picks = readPicks(reply.answer, batch);
  if (picks === undefined) options.onFallback?.(`batch ${number}: the scout answer was unusable`);
  return picks;
}

// Low risk picks come first, then medium, each in batch order. Groups the scout did not pick come last.
function inOrder(picks: readonly Choice[], fallback: readonly Choice[]): Choice[] {
  return [
    ...picks.filter((choice) => choice.risk === 'low'),
    ...picks.filter((choice) => choice.risk === 'medium'),
    ...fallback,
  ];
}

function isFirstOfFile(list: readonly Choice[], index: number): boolean {
  const file = list[index]?.group.file;
  return list.findIndex((choice) => choice.group.file === file) === index;
}

// Takes the first ticket of another file, with the same risk, that can stand between two tickets of one file.
function takeBetween(rest: Choice[], item: Choice): Choice | undefined {
  const index = rest.findIndex(
    (choice, at) =>
      choice.risk === item.risk && choice.group.file !== item.group.file && isFirstOfFile(rest, at),
  );
  return index < 0 ? undefined : rest.splice(index, 1)[0];
}

// Keeps each file's tickets in their order, but does not put two of one file side by side when a
// ticket of another file and the same risk can go between them.
function spreadFiles(list: readonly Choice[]): Choice[] {
  const rest = [...list];
  const out: Choice[] = [];
  for (let item = rest.shift(); item !== undefined; item = rest.shift()) {
    const last = out.at(-1);
    if (last?.group.file === item.group.file) {
      const between = takeBetween(rest, item);
      if (between !== undefined) out.push(between);
    }
    out.push(item);
  }
  return out;
}

// Builds the night's tickets. The scout reads the groups in batches; a batch with no usable answer
// goes by debt, largest first, after the scout's picks.
export async function planNight(options: PlanOptions): Promise<Ticket[]> {
  const groups = groupIssues(options.issues, options.config);
  if (groups.length === 0) return [];
  const picks: Choice[] = [];
  const fallback: Choice[] = [];
  for (const [index, batch] of batches(groups).entries()) {
    const chosen = await scoutBatch(options, batch, index + 1);
    if (chosen === undefined) fallback.push(...byDebt(batch));
    else picks.push(...chosen);
  }
  const first = options.startAt ?? 1;
  return spreadFiles(inOrder(picks, fallback)).map((choice, index) =>
    ticketFor(options.nightId, first + index, choice),
  );
}
