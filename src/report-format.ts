import { STEPS } from './ledger.ts';
import type { BookLine, Facts, Restart } from './report.ts';

export interface NumberedLine {
  number: string;
  time: string;
  line: BookLine;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

// Local clock time, HH:MM.
export function clockOf(iso: string): string {
  const date = new Date(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Local date, DD/MM/YYYY.
export function dayOf(iso: string): string {
  const date = new Date(iso);
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

export function usd(value: number): string {
  return `$${value.toFixed(2)}`;
}

// Kenyan police style: entry 14 of 22 December 2026 is written 14/22/12/2026.
export function numberBook(lines: readonly BookLine[]): NumberedLine[] {
  const perDay = new Map<string, number>();
  return lines.map((line) => {
    const day = dayOf(line.at);
    const count = (perDay.get(day) ?? 0) + 1;
    perDay.set(day, count);
    return { number: `${count}/${day}`, time: clockOf(line.at), line };
  });
}

// Links are kept only when they are https; anything else is shown as plain text.
export function safeHref(url: string | undefined): string | undefined {
  return url !== undefined && /^https:\/\//.test(url) ? url : undefined;
}

export function restartSentence(restart: Restart): string {
  if (restart.ticket === undefined) return 'Night resumed; no ticket was in progress';
  const step = restart.step ?? 'unknown step';
  return `Night resumed; ${restart.ticket} picked up from step ${restart.stepNumber ?? '?'} of ${STEPS.length} (${step})`;
}

// The figures of "The numbers", as label and value pairs. Both renderers print these.
export function figures(facts: Facts): [string, string][] {
  return [
    ['Hours on shift', String(facts.hoursOnShift)],
    ['Longest stretch without a restart', `${facts.longestStretchMinutes} minutes`],
    ['Tickets landed, parked, skipped', `${facts.ticketsLanded}, ${facts.ticketsParked}, ${facts.ticketsSkipped}`],
    ['First-attempt success', `${facts.firstAttemptRate}% (${facts.firstAttemptLanded} of ${facts.attemptedTickets} finished tickets)`],
    ['Open issues before and after', `${facts.issuesBefore}, ${facts.issuesAfter}`],
    ['Debt in minutes before, after and removed', `${facts.debtBeforeMinutes}, ${facts.debtAfterMinutes}, ${facts.debtRemovedMinutes}`],
    ...coverageRows(facts),
    ['Restarts', String(facts.restarts.length)],
    ['Finished steps repeated after a restart', String(facts.repeatedSteps)],
    ['Spend', usd(facts.costUsd)],
  ];
}

// The lines the tests tickets newly tested, and coverage in percent at the start and now, when known.
function coverageRows(facts: Facts): [string, string][] {
  const rows: [string, string][] = [];
  if (facts.testFilesLanded > 0) rows.push(['Lines newly tested', String(facts.linesNewlyTested)]);
  if (facts.coverageBeforePct !== undefined) {
    rows.push(['Coverage in percent, at the start and now', `${facts.coverageBeforePct}%, ${facts.coverageAfterPct ?? facts.coverageBeforePct}%`]);
  }
  return rows;
}
