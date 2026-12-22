import { matchesGlob } from 'node:path';
import type { Ticket } from './ledger.ts';

export interface ChangedFile {
  path: string;
  added: number;
  removed: number;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
}

export interface ScopeLimits {
  maxFiles: number;
  maxChangedLines: number;
  handsOff: string[];
}

export interface ScopeInput {
  changes: ChangedFile[];
  diff: string;
  ticket: Pick<Ticket, 'file'>;
  limits: ScopeLimits;
}

export interface ScopeCheck {
  ok: boolean;
  reasons: string[];
}

const PROTECTED_FILES: RegExp[] = [
  /^package\.json$/,
  /^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/,
  /^tsconfig(\..+)?\.json$/,
  /^(\.eslintrc(\..+)?|eslint\.config\.[cm]?[jt]s|eslint\.config\.json)$/,
  /^\.env(\..*)?$/,
];

const TEST_FILE = /(?:(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$)/;

const SUPPRESSIONS = ['NOSONAR', 'eslint-disable', '@ts-ignore', '@ts-expect-error', '@ts-nocheck'];

function normalise(path: string): string {
  return path.replace(/\\/g, '/');
}

function isProtected(path: string): boolean {
  const name = path.split('/').pop() ?? '';
  return path.startsWith('.github/') || PROTECTED_FILES.some((pattern) => pattern.test(name));
}

function sizeReasons(changes: ChangedFile[], limits: ScopeLimits): string[] {
  const lines = changes.reduce((sum, change) => sum + change.added + change.removed, 0);
  const reasons: string[] = [];
  if (changes.length > limits.maxFiles) {
    reasons.push(`${changes.length} files changed, more than the limit of ${limits.maxFiles}`);
  }
  if (lines > limits.maxChangedLines) {
    reasons.push(`${lines} lines changed, more than the limit of ${limits.maxChangedLines}`);
  }
  return reasons;
}

function fileReasons(change: ChangedFile, limits: ScopeLimits): string[] {
  const path = normalise(change.path);
  const reasons: string[] = [];
  if (change.status === 'deleted') reasons.push(`${path} is deleted`);
  if (limits.handsOff.some((pattern) => matchesGlob(path, pattern))) {
    reasons.push(`${path} is hands-off`);
  }
  if (isProtected(path)) reasons.push(`${path} is config, a lockfile or a secret file`);
  if (TEST_FILE.test(path) && change.removed > change.added) {
    reasons.push(`${path} removes more test lines than it adds`);
  }
  return reasons;
}

function suppressionReasons(diff: string): string[] {
  const added = diff
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .join('\n');
  return SUPPRESSIONS.filter((token) => added.includes(token)).map(
    (token) => `the change adds a suppression (${token})`,
  );
}

export function checkScope({ changes, diff, ticket, limits }: ScopeInput): ScopeCheck {
  if (changes.length === 0) return { ok: false, reasons: ['no change was made'] };
  const ticketFile = normalise(ticket.file);
  const reasons = [
    ...sizeReasons(changes, limits),
    ...changes.flatMap((change) => fileReasons(change, limits)),
    ...suppressionReasons(diff),
  ];
  if (!changes.some((change) => normalise(change.path) === ticketFile)) {
    reasons.push(`the ticket's file ${ticketFile} is not among the changes`);
  }
  return { ok: reasons.length === 0, reasons };
}
