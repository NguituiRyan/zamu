import { basename, extname, matchesGlob } from 'node:path';
import type { TestsConfig, ZamuConfig } from './config.ts';

export function normalisePath(path: string): string {
  return path.replace(/\\/g, '/');
}

// A source file may get tests when an include pattern names it, no exclude pattern does, and it is not hands-off.
// An empty include list matches nothing, so tests are never written by default.
export function isTestable(file: string, config: ZamuConfig, tests: TestsConfig): boolean {
  const path = normalisePath(file);
  if (!tests.include.some((pattern) => matchesGlob(path, pattern))) return false;
  if (tests.exclude.some((pattern) => matchesGlob(path, pattern))) return false;
  return !config.limits.handsOff.some((pattern) => matchesGlob(path, pattern));
}

// The test file a tests ticket may write: the tests dir, then the source's name with `.test` added.
export function testFileFor(file: string, tests: TestsConfig): string {
  const ext = extname(file);
  const dir = normalisePath(tests.dir).replace(/\/+$/, '');
  return `${dir}/${basename(file, ext)}.test${ext}`;
}

// Turns line numbers into ranges: [3, 4, 5, 9] reads "3-5, 9".
export function uncoveredRanges(lines: readonly number[]): string {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const ranges: [number, number][] = [];
  for (const line of sorted) {
    const last = ranges.at(-1);
    if (last && line === last[1] + 1) last[1] = line;
    else ranges.push([line, line]);
  }
  return ranges.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(', ');
}
