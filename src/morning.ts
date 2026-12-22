import type { Ledger } from './ledger.ts';

// The title and body of the morning pull request. The body lists what landed and what was parked, each with its link.

export function morningTitle(ledger: Ledger): string {
  const landed = ledger.tickets.filter((ticket) => ticket.status === 'landed').length;
  return `Night shift ${ledger.startedAt.slice(0, 10)}: ${landed} fixes`;
}

function landedLine(ticket: Ledger['tickets'][number]): string {
  const link = ticket.prUrl ? ` (${ticket.prUrl})` : ' (no pull request)';
  return `- ${ticket.id}: ${ticket.ruleName ?? ticket.rule} in ${ticket.file}${link}`;
}

function parkedLine(ticket: Ledger['tickets'][number]): string {
  const link = ticket.prUrl ? ` (${ticket.prUrl})` : '';
  return `- ${ticket.id} in ${ticket.file}: ${ticket.outcome ?? 'no reason recorded'}${link}`;
}

export function morningBody(ledger: Ledger): string {
  const landed = ledger.tickets.filter((ticket) => ticket.status === 'landed');
  const parked = ledger.tickets.filter((ticket) => ticket.status === 'parked');
  return [
    'Landed:',
    ...(landed.length > 0 ? landed.map(landedLine) : ['- none']),
    '',
    'Parked:',
    ...(parked.length > 0 ? parked.map(parkedLine) : ['- none']),
    '',
    'Zamu never merges this pull request; a person does.',
  ].join('\n');
}
