import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ZamuConfig } from './config.ts';
import type { ClerkAnswer } from './crew/agents.ts';
import { writeFileAtomic } from './files.ts';
import { openLedger, STEPS, type Ledger, type Ticket } from './ledger.ts';
import { clockOf, dayOf, numberBook, restartSentence, usd } from './report-format.ts';
import { renderHtml } from './report-html.ts';
import { renderMarkdown } from './report-text.ts';
import { stripTrailing } from './text.ts';

// One line of events.jsonl. Step events also carry their ticket, attempt, step and status.
export interface ShiftEvent {
  at: string;
  who: string;
  text: string;
  ticket?: string;
  attempt?: number;
  step?: string;
  status?: string;
}

export interface Restart {
  at: string;
  ticket?: string;
  step?: string;
  stepNumber?: number;
}

export interface LandedRow {
  id: string;
  file: string;
  rule: string;
  prUrl?: string;
  sonar: string;
  costUsd: number;
}

export interface ParkedRow {
  id: string;
  file: string;
  reason: string;
  prUrl?: string;
  issues: string[];
  // Tirion found the code itself wrong; such parks are listed first.
  found: boolean;
}

export interface SentBack {
  at: string;
  ticket: string;
  attempt: number;
  reason: string;
  kind: string;
}

// One occurrence in the book: a time, one plain sentence, and what it refers to.
export interface BookLine {
  at: string;
  text: string;
  remark?: string;
  href?: string;
  stamp?: 'landed' | 'parked';
}

// Every figure the report shows. The clerk sees these too, and may use only numbers found here.
export type Facts = {
  nightId: string;
  station: string;
  nightBranch: string;
  start: string;
  end: string;
  hoursOnShift: number;
  longestStretchMinutes: number;
  ticketsLanded: number;
  ticketsParked: number;
  ticketsSkipped: number;
  attemptedTickets: number;
  firstAttemptLanded: number;
  firstAttemptRate: number;
  issuesBefore: number;
  issuesAfter: number;
  debtBeforeMinutes: number;
  debtAfterMinutes: number;
  debtRemovedMinutes: number;
  // Lines the landed tests tickets now show as run, and coverage in percent at the start and now.
  linesNewlyTested: number;
  testFilesLanded: number;
  coverageBeforePct?: number;
  coverageAfterPct?: number;
  costUsd: number;
  restarts: Restart[];
  repeatedSteps: number;
  landed: LandedRow[];
  parked: ParkedRow[];
  sentBack: SentBack[];
  waits: string[];
  book: BookLine[];
  nightPrUrl: string;
  sonarUrl: string;
  // The morning pull request, when one was opened.
  morningPr?: { number: number; url: string };
  // When the spending cap was reached, if it was.
  capReachedAt?: string;
  // Minutes waited when the shift ended while the model still refused calls; undefined otherwise.
  stillRefusedMinutes?: number;
};

export type ClerkWriter = (facts: Facts) => Promise<ClerkAnswer>;

export interface FactsInput {
  ledger: Ledger;
  events: ShiftEvent[];
  sonarUrl: string;
  repo: string;
  nightBranch: string;
}

export interface ReportTarget {
  repo: string;
  nightBranch: string;
  sonarUrl: string;
}

export interface WriteReportInput {
  facts: Facts;
  clerk: ClerkWriter;
  dir: string;
}

const SENT_BACK = /^(\S+) sent back, attempt (\d+) starts: (.*)$/;
const FINISHED = /^(\S+) (landed|parked): (.*)$/;
const WAIT = /waiting \d+ minutes|refused|answers again|lost the network|trying again in \d+ minutes|still failing after \d+ minutes/;
const REFUSING = /; trying again in \d+ minutes$|^still failing after \d+ minutes: /;
const ANSWERS = /answers again/;
const SHIFT_OVER = /^shift over: (.*)$/;
const NUMBER = /\d+(?:\.\d+)?/g;

function group(match: RegExpExecArray | null, index: number): string {
  return match?.[index] ?? '';
}

// A provider's JSON error is of no use to a reader: the text before its first "{" and after its last "}" is kept.
export function plainWait(text: string): string {
  const open = text.indexOf('{');
  if (open === -1) return text;
  const close = text.lastIndexOf('}');
  return `${text.slice(0, open).trimEnd()}${text.slice(close + 1).trimStart()}`.trim();
}

function ticketName(ticket: Ticket): string {
  return ticket.ruleName ?? ticket.rule;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function failureKind(reason: string): string {
  if (/quality gate/i.test(reason)) return 'failed gate';
  if (/checks failed/i.test(reason)) return 'failed check';
  if (/^scope:/i.test(reason)) return 'out of scope';
  return 'sent back';
}

// The gate result as the ticket's outcome records it: OK when landed, otherwise what the gate said.
export function sonarResult(ticket: Ticket): string {
  if (ticket.status === 'landed') return 'OK';
  const outcome = ticket.outcome ?? '';
  if (/quality gate ERROR/.test(outcome)) return 'ERROR';
  if (/did not analyse|did not finish|TIMEOUT/.test(outcome)) return 'TIMEOUT';
  return 'not reached';
}

// Minutes between the start, each restart and the end: the longest of those stretches.
export function longestStretchMinutes(start: string, end: string, restarts: readonly Restart[]): number {
  const points = [start, ...restarts.map((restart) => restart.at), end]
    .map((iso) => Date.parse(iso))
    .sort((a, b) => a - b);
  const gaps = points.slice(1).map((time, index) => time - (points[index] ?? time));
  return Math.round(Math.max(0, ...gaps) / 60_000);
}

// A finished step seen more than once for the same ticket and attempt is a repeat. Should be 0.
export function repeatedSteps(events: readonly ShiftEvent[]): number {
  const counts = new Map<string, number>();
  for (const event of events) {
    if (event.status !== 'finished' || event.ticket === undefined) continue;
    const key = `${event.ticket}|${event.attempt ?? 0}|${event.step ?? ''}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.values()].reduce((sum, count) => sum + Math.max(0, count - 1), 0);
}

function restartsOf(ledger: Ledger): Restart[] {
  return ledger.restarts.map((restart) => {
    const index = restart.step === undefined ? -1 : STEPS.indexOf(restart.step);
    return { at: restart.at, ticket: restart.ticket, step: restart.step, stepNumber: index === -1 ? undefined : index + 1 };
  });
}

function sentBackOf(events: readonly ShiftEvent[]): SentBack[] {
  return events.flatMap((event) => {
    const match = SENT_BACK.exec(event.text);
    if (match === null) return [];
    const reason = group(match, 3);
    return [{ at: event.at, ticket: group(match, 1), attempt: Number(group(match, 2)), reason, kind: failureKind(reason) }];
  });
}

function isWait(event: ShiftEvent): boolean {
  return !SENT_BACK.test(event.text) && !FINISHED.test(event.text) && WAIT.test(event.text);
}

function prUrlOf(ledger: Ledger, id: string): string | undefined {
  return ledger.tickets.find((ticket) => ticket.id === id)?.prUrl;
}

function eventLines(event: ShiftEvent, ledger: Ledger): BookLine[] {
  const sent = SENT_BACK.exec(event.text);
  if (sent !== null) {
    return [{ at: event.at, text: `${group(sent, 1)} sent back, attempt ${group(sent, 2)} starts`, remark: group(sent, 3) }];
  }
  const done = FINISHED.exec(event.text);
  if (done !== null) {
    const stamp: 'landed' | 'parked' = group(done, 2) === 'landed' ? 'landed' : 'parked';
    return [{ at: event.at, text: `${group(done, 1)} ${stamp}`, remark: group(done, 3), href: prUrlOf(ledger, group(done, 1)), stamp }];
  }
  return isWait(event) ? [{ at: event.at, text: plainWait(event.text) }] : [];
}

function shiftOverReason(events: readonly ShiftEvent[]): string | undefined {
  for (const event of events) {
    const match = SHIFT_OVER.exec(event.text);
    if (match !== null) return group(match, 1);
  }
  return undefined;
}

// The entries a person cares about, in time order: shift start and end, tickets started, sent back,
// landed, parked, restarts and waits.
function buildBook(ledger: Ledger, events: readonly ShiftEvent[]): BookLine[] {
  const lines: BookLine[] = [{ at: ledger.startedAt, text: `Shift started for ${ledger.nightId}` }];
  for (const ticket of ledger.tickets) {
    if (ticket.startedAt !== undefined) {
      lines.push({ at: ticket.startedAt, text: `${ticket.id} started: ${ticketName(ticket)} in ${ticket.file}` });
    }
  }
  for (const restart of restartsOf(ledger)) lines.push({ at: restart.at, text: restartSentence(restart) });
  for (const event of events) lines.push(...eventLines(event, ledger));
  if (ledger.finishedAt !== undefined) {
    lines.push({ at: ledger.finishedAt, text: 'Shift ended', remark: shiftOverReason(events) });
  }
  return lines.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// A tests ticket names the lines it tested instead of a rule.
function ruleOf(ticket: Ticket): string {
  if (ticket.kind !== 'tests') return ticketName(ticket);
  return `+${ticket.untested?.covered ?? 0} lines tested`;
}

function landedRow(ticket: Ticket): LandedRow {
  return { id: ticket.id, file: ticket.file, rule: ruleOf(ticket), prUrl: ticket.prUrl, sonar: sonarResult(ticket), costUsd: ticket.costUsd };
}

function parkedRow(ticket: Ticket, found: boolean): ParkedRow {
  return {
    id: ticket.id,
    file: ticket.file,
    reason: ticket.outcome ?? 'no reason was recorded',
    prUrl: ticket.prUrl,
    issues: ticket.issues.map((issue) => issue.message),
    found,
  };
}

// Tirion's FOUND answers are logged against their ticket by the fix step.
const FOUND_EVENT = /Tirion found a problem in the code: /;

function foundTickets(events: readonly ShiftEvent[]): Set<string> {
  return new Set(events.filter((event) => event.ticket !== undefined && FOUND_EVENT.test(event.text)).map((event) => event.ticket ?? ''));
}

// The parked rows, with the FOUND ones first; the sort keeps the rest in ledger order.
function parkedRows(parked: readonly Ticket[], events: readonly ShiftEvent[]): ParkedRow[] {
  const found = foundTickets(events);
  return parked
    .map((ticket) => parkedRow(ticket, found.has(ticket.id)))
    .sort((a, b) => Number(b.found) - Number(a.found));
}

// The model was still refusing when the shift ended: the last refusal line came after the last answer.
function stillRefusedMinutes(ledger: Ledger, events: readonly ShiftEvent[]): number | undefined {
  let refusing = false;
  for (const event of events) {
    if (REFUSING.test(event.text)) refusing = true;
    else if (ANSWERS.test(event.text)) refusing = false;
  }
  return refusing ? (ledger.refusals?.minutes ?? 0) : undefined;
}

// Every figure is computed here; the clerk only words them.
export function buildFacts(input: FactsInput): Facts {
  const { ledger, events, sonarUrl, repo, nightBranch } = input;
  const end = ledger.finishedAt ?? ledger.endsAt;
  const restarts = restartsOf(ledger);
  const landed = ledger.tickets.filter((ticket) => ticket.status === 'landed');
  const parked = ledger.tickets.filter((ticket) => ticket.status === 'parked');
  const attempted = landed.length + parked.length;
  const testLanded = landed.filter((ticket) => ticket.kind === 'tests');
  const firstAttemptLanded = landed.filter((ticket) => ticket.attempt === 1).length;
  const debtBefore = ledger.baseline?.debtMinutes ?? 0;
  const debtAfter = ledger.latest?.debtMinutes ?? debtBefore;
  return {
    nightId: ledger.nightId,
    station: repo,
    nightBranch,
    start: ledger.startedAt,
    end,
    hoursOnShift: round1((Date.parse(end) - Date.parse(ledger.startedAt)) / 3_600_000),
    longestStretchMinutes: longestStretchMinutes(ledger.startedAt, end, restarts),
    ticketsLanded: landed.length,
    ticketsParked: parked.length,
    ticketsSkipped: ledger.tickets.filter((ticket) => ticket.status === 'skipped').length,
    attemptedTickets: attempted,
    firstAttemptLanded,
    firstAttemptRate: attempted === 0 ? 0 : Math.round((firstAttemptLanded * 100) / attempted),
    issuesBefore: ledger.baseline?.issues ?? 0,
    issuesAfter: ledger.latest?.issues ?? ledger.baseline?.issues ?? 0,
    debtBeforeMinutes: debtBefore,
    debtAfterMinutes: debtAfter,
    debtRemovedMinutes: debtBefore - debtAfter,
    linesNewlyTested: testLanded.reduce((sum, ticket) => sum + (ticket.untested?.covered ?? 0), 0),
    testFilesLanded: testLanded.length,
    coverageBeforePct: ledger.baseline?.coverage,
    coverageAfterPct: ledger.latest?.coverage ?? ledger.baseline?.coverage,
    costUsd: ledger.costUsd,
    restarts,
    repeatedSteps: repeatedSteps(events),
    landed: landed.map(landedRow),
    parked: parkedRows(parked, events),
    sentBack: sentBackOf(events),
    waits: events.filter(isWait).map((event) => plainWait(event.text)),
    book: buildBook(ledger, events),
    nightPrUrl: `https://github.com/${repo}/pulls?q=${encodeURIComponent(`is:pr is:open head:${nightBranch}`)}`,
    sonarUrl,
    morningPr: ledger.morningPullRequest,
    capReachedAt: ledger.capReachedAt,
    stillRefusedMinutes: stillRefusedMinutes(ledger, events),
  };
}

// The plain opening, built in code. Used when the clerk fails or uses a number that is not in the facts.
export function plainOpening(facts: Facts): ClerkAnswer {
  const headline =
    facts.ticketsLanded === 0 ? 'Nothing landed on this shift' : `${facts.ticketsLanded} landed, ${facts.ticketsParked} parked`;
  const opening =
    `The night ran from ${clockOf(facts.start)} to ${clockOf(facts.end)} on ${dayOf(facts.start)}. ` +
    `${facts.ticketsLanded} ticket(s) landed and ${facts.ticketsParked} were parked; there were ${facts.restarts.length} restart(s). ` +
    `Spend was ${usd(facts.costUsd)}.`;
  return { headline, opening };
}

function usesOnlyFactNumbers(answer: ClerkAnswer, facts: Facts): boolean {
  const known = new Set(JSON.stringify(facts).match(NUMBER) ?? []);
  const used = `${answer.headline} ${answer.opening}`.match(NUMBER) ?? [];
  return used.every((number) => known.has(number));
}

// The clerk's words when the call works and every number in them is in the facts; otherwise the plain opening.
export async function clerkOpening(facts: Facts, clerk: ClerkWriter): Promise<ClerkAnswer> {
  try {
    const answer = await clerk(facts);
    if (usesOnlyFactNumbers(answer, facts)) return answer;
  } catch {
    // The model call failed; the plain opening below stands in for it.
  }
  return plainOpening(facts);
}

export async function writeReport({ facts, clerk, dir }: WriteReportInput): Promise<ClerkAnswer> {
  const opening = await clerkOpening(facts, clerk);
  await writeFileAtomic(join(dir, 'morning-report.md'), renderMarkdown(facts, opening));
  await writeFileAtomic(join(dir, 'morning-report.html'), renderHtml(facts, opening));
  return opening;
}

// Reads events.jsonl, one JSON object per line. A night with no events file has none. A line that is not
// whole JSON (a kill cut it short) is skipped, so one bad line never stops the report.
export async function readEvents(dir: string): Promise<ShiftEvent[]> {
  const raw = await readFile(join(dir, 'events.jsonl'), 'utf8').catch(() => '');
  return raw
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap(parseEventLine);
}

function parseEventLine(line: string): ShiftEvent[] {
  try {
    return [JSON.parse(line) as ShiftEvent];
  } catch {
    return [];
  }
}

// The newest night in runs/ by its start time, whether or not it finished.
export async function newestNight(runsDir: string): Promise<string | undefined> {
  const entries = await readdir(runsDir, { withFileTypes: true }).catch(() => []);
  let newest: { id: string; startedAt: string } | undefined;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const startedAt = (await openLedger(join(runsDir, entry.name)))?.ledger().startedAt;
    if (startedAt !== undefined && (newest === undefined || startedAt > newest.startedAt)) {
      newest = { id: entry.name, startedAt };
    }
  }
  return newest?.id;
}

// The folder in runs/ whose name equals the typed id, under the name the listing gives. Nothing else is read.
export async function nightNamed(runsDir: string, typed: string): Promise<string | undefined> {
  const entries = await readdir(runsDir, { withFileTypes: true }).catch(() => []);
  return entries.find((entry) => entry.isDirectory() && entry.name === typed)?.name;
}

export function targetOf(config: ZamuConfig): ReportTarget {
  const host = stripTrailing(config.sonar.host, '/');
  const organization = config.sonar.organization === '' ? '' : `&organization=${encodeURIComponent(config.sonar.organization)}`;
  return {
    repo: config.target.repo,
    nightBranch: config.target.nightBranch,
    sonarUrl: `${host}/dashboard?id=${encodeURIComponent(config.sonar.projectKey)}${organization}`,
  };
}

// Builds the facts of a night from its ledger and its events file, then writes both report files.
export async function reportNight(
  dir: string,
  ledger: Ledger,
  target: ReportTarget,
  clerk: ClerkWriter,
): Promise<ClerkAnswer> {
  const events = await readEvents(dir);
  return writeReport({ facts: buildFacts({ ledger, events, ...target }), clerk, dir });
}
