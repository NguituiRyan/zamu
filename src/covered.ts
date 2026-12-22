import { normalisePath, uncoveredRanges } from './untested.ts';

export interface CoverageJudgement {
  ok: boolean;
  covered: number;
  total: number;
  reason: string;
}

// Two paths name the same file when one is the other with a folder in front, cut at a / boundary.
function samePath(report: string, file: string): boolean {
  if (report === file) return true;
  return report.endsWith(`/${file}`) || file.endsWith(`/${report}`);
}

// Reads an lcov report and returns the lines of one source file with a hit count above 0.
export function coveredLines(lcov: string, file: string): Set<number> {
  const wanted = normalisePath(file);
  const run = new Set<number>();
  let matched = false;
  for (const raw of lcov.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('SF:')) matched = samePath(normalisePath(line.slice(3)), wanted);
    else if (line === 'end_of_record') matched = false;
    else if (matched && line.startsWith('DA:')) {
      const [number = '', hits = ''] = line.slice(3).split(',');
      if (Number(hits) > 0) run.add(Number(number));
    }
  }
  return run;
}

// The check needs 3 of the untested lines to run, or all of them when there are fewer than 3.
export function judgeCoverage(untested: readonly number[], run: ReadonlySet<number>): CoverageJudgement {
  const covered = untested.filter((line) => run.has(line)).length;
  const needed = Math.min(3, untested.length);
  const missing = untested.filter((line) => !run.has(line));
  const reason = `${covered} of ${untested.length} untested lines are now run, ${needed} needed; still not run: ${uncoveredRanges(missing)}`;
  return { ok: covered >= needed, covered, total: untested.length, reason };
}
