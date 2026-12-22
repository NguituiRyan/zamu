import { matchesGlob } from 'node:path';
import type { TestsConfig, ZamuConfig } from '../config.ts';
import type { Ticket } from '../ledger.ts';
import type { UntestedFile } from '../sonar.ts';
import { normalisePath, testFileFor, uncoveredRanges } from '../untested.ts';
import { slug } from './plan.ts';

// The position of the first include pattern that matches the file; a file matching none goes last.
function includeRank(file: string, patterns: readonly string[]): number {
  const index = patterns.findIndex((pattern) => matchesGlob(file, pattern));
  return index === -1 ? patterns.length : index;
}

// One tests ticket per untested file: by the owner's include order, then most uncovered lines first.
// Each names the one test file it may write.
export function testTickets(
  untested: readonly UntestedFile[],
  config: ZamuConfig,
  tests: TestsConfig,
  nightId: string,
  startAt: number,
): Ticket[] {
  const ranked = untested.map((entry) => ({ entry, rank: includeRank(normalisePath(entry.file), tests.include) }));
  ranked.sort((a, b) => a.rank - b.rank || b.entry.uncovered - a.entry.uncovered || (a.entry.file < b.entry.file ? -1 : 1));
  return ranked.map(({ entry }, index): Ticket => {
    const id = `T-${String(startAt + index).padStart(3, '0')}`;
    const testFile = testFileFor(entry.file, tests);
    return {
      id,
      kind: 'tests',
      testFile,
      rule: 'untested',
      ruleName: 'Missing tests',
      file: normalisePath(entry.file),
      issues: [],
      debtMinutes: Math.ceil(entry.lines.length / 2),
      untested: { lines: [...entry.lines], toCover: entry.toCover },
      hint: `Write tests in ${testFile} that cover the uncovered lines ${uncoveredRanges(entry.lines)} of ${normalisePath(entry.file)}.`,
      status: 'todo',
      attempt: 0,
      branch: `zamu/${nightId}/${id.toLowerCase()}-tests-${slug(entry.file)}`,
      costUsd: 0,
      tirionSessions: [],
    };
  });
}
