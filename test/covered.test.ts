import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coveredLines, judgeCoverage } from '../src/covered.ts';

const lcov = [
  'SF:src/a.ts',
  'DA:2,1',
  'DA:3,0',
  'DA:7,4',
  'end_of_record',
  'SF:src/b.ts',
  'DA:2,5',
  'end_of_record',
].join('\n');

test('coveredLines reads only the lines with a hit above 0 for the named file', () => {
  assert.deepEqual([...coveredLines(lcov, 'src/a.ts')].sort((x, y) => x - y), [2, 7]);
  assert.deepEqual([...coveredLines(lcov, 'src/b.ts')], [2]);
});

test('coveredLines matches a report path that has a folder in front', () => {
  const prefixed = lcov.replace('SF:src/a.ts', 'SF:/repo/src/a.ts');
  assert.deepEqual([...coveredLines(prefixed, 'src/a.ts')].sort((x, y) => x - y), [2, 7]);
});

test('coveredLines does not match a shorter report path for a file in a folder', () => {
  const root = lcov.replace('SF:src/a.ts', 'SF:a.ts');
  assert.deepEqual([...coveredLines(root, 'src/a.ts')], []);
  assert.deepEqual([...coveredLines(root.replace('SF:a.ts', 'SF:data.ts'), 'lib/data.ts')], []);
});

test('coveredLines is empty for a file the report does not name', () => {
  assert.deepEqual([...coveredLines(lcov, 'src/c.ts')], []);
});

test('judgeCoverage passes when 3 of the untested lines now run', () => {
  const judged = judgeCoverage([2, 3, 7, 8], new Set([2, 7, 8]));
  assert.equal(judged.ok, true);
  assert.equal(judged.covered, 3);
  assert.equal(judged.total, 4);
});

test('judgeCoverage fails when too few of the untested lines run', () => {
  const judged = judgeCoverage([2, 3, 7, 8], new Set([2]));
  assert.equal(judged.ok, false);
  assert.equal(judged.covered, 1);
  assert.match(judged.reason, /1 of 4 untested lines are now run, 3 needed; still not run: 3, 7-8/);
});

test('judgeCoverage needs all lines when there are fewer than 3', () => {
  assert.equal(judgeCoverage([5], new Set([5])).ok, true);
  assert.equal(judgeCoverage([5, 6], new Set([5])).ok, false);
  assert.equal(judgeCoverage([5, 6], new Set([5, 6])).ok, true);
});
