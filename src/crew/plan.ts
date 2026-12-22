import { matchesGlob } from 'node:path';
import type { ZamuConfig } from '../config.ts';
import type { Ticket } from '../ledger.ts';
import type { SonarIssue } from '../sonar.ts';

export const MAX_GROUP_ISSUES = 6;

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
  // Asks the scout to pick groups. The answer is checked here, so any shape is accepted.
  ask: (groups: readonly IssueGroup[]) => Promise<unknown>;
}

interface Choice {
  group: IssueGroup;
  hint: string | undefined;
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
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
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
  if (pick.risk !== 'low' && pick.risk !== 'medium') return undefined;
  return { group, hint: typeof pick.hint === 'string' ? pick.hint : undefined };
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

async function askScout(
  ask: PlanOptions['ask'],
  groups: readonly IssueGroup[],
): Promise<unknown> {
  try {
    return await ask(groups);
  } catch {
    // A failed model call is treated like an unusable answer, so the plan still gets built.
    return undefined;
  }
}

function ticketFor(nightId: string, index: number, choice: Choice): Ticket {
  const id = `T-${String(index + 1).padStart(3, '0')}`;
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

// Builds the night's tickets. The scout's order is kept; when its answer is unusable, the
// groups go by debt, largest first, with no hint.
export async function planNight(options: PlanOptions): Promise<Ticket[]> {
  const groups = groupIssues(options.issues, options.config);
  if (groups.length === 0) return [];
  const answer = await askScout(options.ask, groups);
  const choices = readPicks(answer, groups) ?? byDebt(groups);
  return choices.map((choice, index) => ticketFor(options.nightId, index, choice));
}
