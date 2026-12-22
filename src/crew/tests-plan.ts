import type { TestsConfig, ZamuConfig } from '../config.ts';
import type { Ticket } from '../ledger.ts';
import type { UntestedFile } from '../sonar.ts';
import { normalisePath, testFileFor, uncoveredRanges } from '../untested.ts';
import { slug } from './plan.ts';


// One tests ticket per untested file, most uncovered lines first. Each names the one test file it may write.
export function testTickets(
  untested: readonly UntestedFile[],
  config: ZamuConfig,
  tests: TestsConfig,
  nightId: string,
  startAt: number,
): Ticket[] {
  const sorted = [...untested].sort((a, b) => b.uncovered - a.uncovered || (a.file < b.file ? -1 : 1));
  return sorted.map((entry, index): Ticket => {
    const id = `T-${String(startAt + index).padStart(3, '0')}`;
    const testFile = testFileFor(entry.file, tests);
    return {
      id,
      kind: 'tests',
      testFile,
      rule: 'untested',
      file: normalisePath(entry.file),
      issues: [],
      debtMinutes: 0,
      hint: `Write tests in ${testFile} that cover the uncovered lines ${uncoveredRanges(entry.lines)} of ${normalisePath(entry.file)}.`,
      status: 'todo',
      attempt: 0,
      branch: `zamu/${nightId}/${id.toLowerCase()}-tests-${slug(entry.file)}`,
      costUsd: 0,
      tirionSessions: [],
    };
  });
}
