import type { ClerkAnswer } from './crew/agents.ts';
import type { BookLine, Facts, ParkedRow } from './report.ts';
import { clockOf, dayOf, figures, numberBook, restartSentence, safeHref, usd } from './report-format.ts';

// Markdown text on one line, with the characters that could start markup escaped.
export function md(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]|<>]/g, (char) => `\\${char}`).trim();
}

function link(label: string, url: string | undefined): string {
  const href = safeHref(url);
  if (href === undefined) return md(label);
  return `[${md(label)}](${href.replace(/[()\s]/g, (char) => encodeURIComponent(char))})`;
}

function table(headers: string[], rows: string[][]): string[] {
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ];
}

function head(facts: Facts, opening: ClerkAnswer): string[] {
  return [
    `# ${md(opening.headline)}`,
    '',
    md(opening.opening),
    '',
    `Station: ${md(facts.station)}. Shift: ${dayOf(facts.start)}, from ${clockOf(facts.start)} to ${clockOf(facts.end)}. On duty: Scout, Fundi, Inspector, Clerk.`,
    '',
  ];
}

function parkedLine(row: ParkedRow): string {
  const issues = row.issues.length > 0 ? ` Issue: ${md(row.issues.join('; '))}.` : '';
  const pr = row.prUrl === undefined ? 'no pull request was opened' : link('open the pull request', row.prUrl);
  return `- ${md(row.id)} in ${md(row.file)} was parked: ${md(row.reason)}.${issues} ${pr}.`;
}

function acceptLine(facts: Facts): string {
  if (facts.morningPr !== undefined) {
    const pull = link(`#${facts.morningPr.number}`, facts.morningPr.url);
    return `- Accept the morning pull request ${pull}: it merges the night branch (${md(facts.nightBranch)}) into the default branch. Zamu never merges it.`;
  }
  if (facts.landed.length > 0) {
    return `- Accept the night branch (${md(facts.nightBranch)}) pull request: ${link('open the pull requests from it', facts.nightPrUrl)}.`;
  }
  return '- No ticket landed, so there is no pull request to accept.';
}

function needsYou(facts: Facts): string[] {
  const lines = [acceptLine(facts)];
  if (facts.capReachedAt !== undefined) {
    lines.push(`- The spending cap was reached at ${md(facts.capReachedAt)}, so no more tickets were started.`);
  }
  for (const row of facts.parked) lines.push(parkedLine(row));
  if (facts.parked.length === 0) lines.push('- Nothing is parked.');
  return ['## Needs you', '', ...lines, ''];
}

function whatChanged(facts: Facts): string[] {
  const heading = ['## What changed', ''];
  if (facts.landed.length === 0) return [...heading, 'No ticket landed on this shift.', ''];
  const rows = facts.landed.map((row) => [
    md(row.id),
    md(row.file),
    md(row.rule),
    row.prUrl === undefined ? '—' : link('pull request', row.prUrl),
    link(row.sonar, facts.sonarUrl),
    md(usd(row.costUsd)),
  ]);
  return [...heading, ...table(['Ticket', 'File', 'Rule', 'Pull request', 'SonarQube', 'Cost'], rows), ''];
}

function whatWentWrong(facts: Facts): string[] {
  const items = [
    ...facts.sentBack.map(
      (row) =>
        `- ${clockOf(row.at)} ${md(row.ticket)} was sent back (${md(row.kind)}); attempt ${row.attempt} started: ${md(row.reason)}.`,
    ),
    ...facts.restarts.map((row) => `- ${clockOf(row.at)} ${md(restartSentence(row))}.`),
    ...facts.waits.map((text) => `- Waited: ${md(text)}.`),
  ];
  if (facts.stillRefusedMinutes !== undefined) {
    items.push(`- The model was still refusing calls when the shift ended, after ${facts.stillRefusedMinutes} minutes of waiting.`);
  }
  if (items.length === 0) items.push('Nothing went wrong: no send-backs, failed checks, failed gates, restarts or waits.');
  return ['## What went wrong', '', ...items, ''];
}

function numbers(facts: Facts): string[] {
  return ['## The numbers', '', ...figures(facts).map(([label, value]) => `- ${md(label)}: ${md(value)}`), ''];
}

function remarkText(line: BookLine): string {
  const parts = [line.stamp === undefined ? '' : line.stamp.toUpperCase(), line.remark ?? ''].filter((part) => part !== '').map(md);
  if (line.href !== undefined) parts.push(link('pull request', line.href));
  return parts.length > 0 ? parts.join(' ') : '—';
}

function book(facts: Facts): string[] {
  const rows = numberBook(facts.book).map(({ number, time, line }) => [md(number), md(time), md(line.text), remarkText(line)]);
  return ['## Occurrence Book', '', ...table(['OB No.', 'Time', 'Occurrence', 'Remarks'], rows), ''];
}

export function renderMarkdown(facts: Facts, opening: ClerkAnswer): string {
  const sections = [
    ...head(facts, opening),
    ...needsYou(facts),
    ...whatChanged(facts),
    ...whatWentWrong(facts),
    ...numbers(facts),
    ...book(facts),
  ];
  return `${sections.join('\n')}\n`;
}
