import type { ClerkAnswer } from './crew/agents.ts';
import type { BookLine, Facts, ParkedRow } from './report.ts';
import { clockOf, dayOf, figures, numberBook, restartSentence, safeHref, usd, type NumberedLine } from './report-format.ts';

const STYLE = `
:root { --paper: #f4eedc; --ink: #1f2a44; --rule: #a9bfd6; --margin: #c8453b; --green: #2e6b4f; --red: #b23a2e; --muted: #5a6a86; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font-family: Georgia, 'Times New Roman', serif; }
.page { max-width: 880px; margin: 0 auto; padding: 0 24px 32px; font-size: 17px; line-height: 32px;
  background-color: var(--paper);
  background-image: repeating-linear-gradient(to bottom, transparent 0, transparent 31px, var(--rule) 31px, var(--rule) 32px);
  background-size: 100% 32px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.mono { font-family: ui-monospace, Consolas, 'Courier New', monospace; }
.kicker { margin: 0; font-weight: 700; letter-spacing: 0.3em; }
p { margin: 0; }
.headline { margin: 0; font-size: 30px; line-height: 64px; font-weight: 700; }
.hero { display: grid; grid-template-columns: repeat(4, 1fr); margin-top: 32px; border-top: 2px solid var(--ink); border-bottom: 2px solid var(--ink); }
.fig { display: flex; flex-direction: column; padding: 0 12px; border-left: 1px solid var(--rule); }
.fig:first-child { border-left: 0; }
.num { font-family: ui-monospace, Consolas, 'Courier New', monospace; font-size: 26px; line-height: 32px; }
.lbl { font-size: 13px; line-height: 32px; text-transform: uppercase; letter-spacing: 0.08em; }
section h2 { margin: 32px 0 0; font-size: 18px; line-height: 32px; letter-spacing: 0.15em; text-transform: uppercase; border-bottom: 1px solid var(--ink); }
ul { margin: 0; padding-left: 1.2em; }
table { width: 100%; border-collapse: collapse; }
th { text-align: left; padding: 0 8px; font-family: ui-monospace, Consolas, 'Courier New', monospace; font-size: 13px; line-height: 32px; letter-spacing: 0.05em; }
td { padding: 0 8px; vertical-align: top; line-height: 32px; }
.book th:nth-child(3), .book td:nth-child(3) { border-left: 2px solid var(--margin); }
a { color: var(--ink); }
.stamp { display: inline-block; padding: 0 6px; border: 3px double; font: 700 12px/20px ui-monospace, Consolas, 'Courier New', monospace; letter-spacing: 0.15em; text-transform: uppercase; transform: rotate(-4deg); }
.stamp.landed { color: var(--green); border-color: var(--green); }
.stamp.parked { color: var(--red); border-color: var(--red); }
.foot { margin-top: 32px; font-size: 13px; line-height: 32px; color: var(--muted); }
@media (max-width: 480px) {
  .page { padding: 0 16px 24px; }
  .hero { grid-template-columns: repeat(2, 1fr); }
  table, tbody, tr, td { display: block; width: 100%; }
  thead { display: none; }
  tr { border-bottom: 1px solid var(--rule); }
  td { padding: 0 4px; }
  td::before { content: attr(data-label) ': '; font-family: ui-monospace, Consolas, 'Courier New', monospace; color: var(--muted); }
  .book th:nth-child(3), .book td:nth-child(3) { border-left: 0; }
}
@media print { @page { size: A4; margin: 16mm; } }
`;

// Escapes every value that goes into the page.
export function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function anchor(label: string, url: string | undefined): string {
  const href = safeHref(url);
  if (href === undefined) return esc(label);
  return `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}</a>`;
}

function section(title: string, inner: string): string {
  return `<section><h2>${esc(title)}</h2>${inner}</section>`;
}

// Cells are HTML already escaped by the caller; each cell is labelled for the narrow layout.
function table(headers: string[], rows: string[][], cls: string): string {
  const head = `<thead><tr>${headers.map((header) => `<th>${esc(header)}</th>`).join('')}</tr></thead>`;
  const body = rows
    .map((row) => `<tr>${row.map((cell, index) => `<td data-label="${esc(headers[index] ?? '')}">${cell}</td>`).join('')}</tr>`)
    .join('');
  return `<table class="${cls}">${head}<tbody>${body}</tbody></table>`;
}

function head(facts: Facts): string {
  return [
    '<header>',
    '<p class="kicker">OCCURRENCE BOOK</p>',
    `<p>Station: <span class="mono">${esc(facts.station)}</span></p>`,
    `<p>Shift: <span class="mono">${esc(dayOf(facts.start))}</span>, from <span class="mono">${esc(clockOf(facts.start))}</span> to <span class="mono">${esc(clockOf(facts.end))}</span></p>`,
    '<p>On duty: Scout, Fundi, Inspector, Clerk</p>',
    '</header>',
  ].join('');
}

// The third figure: lines newly tested when there are tests tickets, otherwise minutes of debt removed.
function thirdCell(facts: Facts): [string, string] {
  if (facts.testFilesLanded > 0) return ['Lines newly tested', String(facts.linesNewlyTested)];
  return ['Minutes of debt removed', String(facts.debtRemovedMinutes)];
}

function hero(facts: Facts): string {
  const cells: [string, string][] = [
    ['Hours on shift', String(facts.hoursOnShift)],
    ['Tickets landed', String(facts.ticketsLanded)],
    thirdCell(facts),
    ['Dollars spent', usd(facts.costUsd)],
  ];
  const items = cells.map(
    ([label, value]) => `<div class="fig"><span class="num">${esc(value)}</span><span class="lbl">${esc(label)}</span></div>`,
  );
  return `<div class="hero">${items.join('')}</div>`;
}

function parkedItem(row: ParkedRow): string {
  const issues = row.issues.length > 0 ? ` Issue: ${esc(row.issues.join('; '))}.` : '';
  const pr = row.prUrl === undefined ? 'no pull request was opened' : anchor('open the pull request', row.prUrl);
  return `<li><span class="mono">${esc(row.id)}</span> in <span class="mono">${esc(row.file)}</span> was parked: ${esc(row.reason)}.${issues} ${pr}.</li>`;
}

function acceptItem(facts: Facts): string {
  if (facts.morningPr !== undefined) {
    const pull = anchor(`#${facts.morningPr.number}`, facts.morningPr.url);
    return `<li>Accept the morning pull request ${pull}: it merges the night branch (<span class="mono">${esc(facts.nightBranch)}</span>) into the default branch. Zamu never merges it.</li>`;
  }
  if (facts.landed.length > 0) {
    return `<li>Accept the night branch (<span class="mono">${esc(facts.nightBranch)}</span>) pull request: ${anchor('open the pull requests from it', facts.nightPrUrl)}.</li>`;
  }
  return '<li>No ticket landed, so there is no pull request to accept.</li>';
}

function needsYou(facts: Facts): string {
  const capped =
    facts.capReachedAt === undefined ? [] : [`<li>The spending cap was reached at ${esc(facts.capReachedAt)}, so no more tickets were started.</li>`];
  const items = [
    acceptItem(facts),
    ...capped,
    ...facts.parked.map(parkedItem),
  ];
  if (facts.parked.length === 0) items.push('<li>Nothing is parked.</li>');
  return `<ul>${items.join('')}</ul>`;
}

function whatChanged(facts: Facts): string {
  if (facts.landed.length === 0) return '<p>No ticket landed on this shift.</p>';
  const rows = facts.landed.map((row) => [
    `<span class="mono">${esc(row.id)}</span>`,
    `<span class="mono">${esc(row.file)}</span>`,
    esc(row.rule),
    row.prUrl === undefined ? '—' : anchor('pull request', row.prUrl),
    anchor(row.sonar, facts.sonarUrl),
    esc(usd(row.costUsd)),
  ]);
  return table(['Ticket', 'File', 'Rule', 'Pull request', 'SonarQube', 'Cost'], rows, 'changed');
}

function wentWrong(facts: Facts): string {
  const items = [
    ...facts.sentBack.map(
      (row) =>
        `<li><span class="mono">${esc(clockOf(row.at))}</span> ${esc(row.ticket)} was sent back (${esc(row.kind)}); attempt ${row.attempt} started: ${esc(row.reason)}.</li>`,
    ),
    ...facts.restarts.map((row) => `<li><span class="mono">${esc(clockOf(row.at))}</span> ${esc(restartSentence(row))}.</li>`),
    ...facts.waits.map((text) => `<li>Waited: ${esc(text)}.</li>`),
    ...(facts.stillRefusedMinutes === undefined
      ? []
      : [`<li>The model was still refusing calls when the shift ended, after ${facts.stillRefusedMinutes} minutes of waiting.</li>`]),
  ];
  if (items.length === 0) {
    return '<p>Nothing went wrong: no send-backs, failed checks, failed gates, restarts or waits.</p>';
  }
  return `<ul>${items.join('')}</ul>`;
}

function numbers(facts: Facts): string {
  const items = figures(facts).map(([label, value]) => `<li>${esc(label)}: <span class="mono">${esc(value)}</span></li>`);
  return `<ul>${items.join('')}</ul>`;
}

function stampHtml(stamp: 'landed' | 'parked' | undefined): string {
  if (stamp === undefined) return '';
  return `<span class="stamp ${stamp}">${stamp === 'landed' ? 'Landed' : 'Parked'}</span> `;
}

function bookRow(entry: NumberedLine): string[] {
  const line: BookLine = entry.line;
  const remark = line.remark === undefined ? '' : esc(line.remark);
  const pr = line.href === undefined ? '' : anchor('pull request', line.href);
  return [
    `<span class="mono">${esc(entry.number)}</span>`,
    `<span class="mono">${esc(entry.time)}</span>`,
    esc(line.text),
    `${stampHtml(line.stamp)}${[remark, pr].filter((part) => part !== '').join(' ')}`,
  ];
}

function book(facts: Facts): string {
  const rows = numberBook(facts.book).map(bookRow);
  return table(['OB No.', 'Time', 'Occurrence', 'Remarks'], rows, 'book');
}

function footer(): string {
  return '<footer class="foot"><p>Written by the Zamu night crew</p><p>Built by <a href="https://rytrix.co.ke" target="_blank" rel="noopener">Rytrix</a></p></footer>';
}

export function renderHtml(facts: Facts, opening: ClerkAnswer): string {
  const body = [
    head(facts),
    `<h1 class="headline">${esc(opening.headline)}</h1>`,
    `<p>${esc(opening.opening)}</p>`,
    hero(facts),
    section('Needs you', needsYou(facts)),
    section('What changed', whatChanged(facts)),
    section('What went wrong', wentWrong(facts)),
    section('The numbers', numbers(facts)),
    section('Occurrence Book', book(facts)),
    footer(),
  ].join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(`Occurrence Book, ${facts.nightId}`)}</title>
<style>${STYLE}</style>
</head>
<body>
<main class="page">
${body}
</main>
</body>
</html>
`;
}
