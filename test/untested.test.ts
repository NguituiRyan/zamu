import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ZamuConfig } from '../src/config.ts';
import { isTestable, testFileFor, uncoveredRanges } from '../src/untested.ts';

const config = {
  limits: { handsOff: ['src/legacy/**'] },
  target: { tests: { dir: 'test', include: ['src/**/*.ts'], exclude: ['src/gen/**'], minUncovered: 8, maxLines: 250, coverage: [] } },
} as unknown as ZamuConfig;

const tests = config.target.tests!;

test('uncoveredRanges joins consecutive lines into ranges', () => {
  assert.equal(uncoveredRanges([9, 3, 4, 5, 4]), '3-5, 9');
  assert.equal(uncoveredRanges([]), '');
});

test('isTestable applies include, exclude and hands-off patterns', () => {
  assert.equal(isTestable('src/crew/plan.ts', config, tests), true);
  assert.equal(isTestable('src/gen/out.ts', config, tests), false);
  assert.equal(isTestable('src/legacy/old.ts', config, tests), false);
  assert.equal(isTestable('docs/readme.md', config, tests), false);
});

test('testFileFor drops every slash at the end of the tests dir', () => {
  assert.equal(testFileFor('src/a.ts', { ...tests, dir: 'tests///' }), 'tests/src-a.test.ts');
  assert.equal(testFileFor('src/a.ts', { ...tests, dir: 'tests' }), 'tests/src-a.test.ts');
});

test('testFileFor gives each source file its own test file, from its whole path', () => {
  assert.equal(testFileFor('src/crew/plan.ts', tests), 'test/src-crew-plan.test.ts');
  assert.equal(
    testFileFor('app/api/payouts/[id]/status/route.ts', { ...tests, dir: 'tests/night' }),
    'tests/night/app-api-payouts-id-status-route.test.ts',
  );
});
