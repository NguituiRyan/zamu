import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkScope, type ChangedFile, type ScopeLimits } from '../src/guard.ts';

const limits: ScopeLimits = { maxFiles: 3, maxChangedLines: 120, handsOff: ['src/vendor/**'] };
const ticket = { file: 'src/app.ts' };

function change(path: string, overrides: Partial<ChangedFile> = {}): ChangedFile {
  return { path, added: 2, removed: 1, status: 'modified', ...overrides };
}

function check(
  changes: ChangedFile[],
  diff = '',
  overrides: Partial<{ limits: ScopeLimits; file: string }> = {},
) {
  return checkScope({
    changes,
    diff,
    ticket: { file: overrides.file ?? ticket.file },
    limits: overrides.limits ?? limits,
  });
}

test('checkScope accepts a small change to the ticket file', () => {
  assert.deepEqual(check([change('src/app.ts')], '+const x = 1;\n'), { ok: true, reasons: [] });
});

test('checkScope refuses when nothing changed', () => {
  const result = check([]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.reasons, ['no change was made']);
});

test('checkScope refuses more files than maxFiles', () => {
  const changes = [change('src/app.ts'), change('src/a.ts'), change('src/b.ts'), change('src/c.ts')];
  const result = check(changes);
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((reason) => reason.includes('4 files changed')));
});

test('checkScope refuses more changed lines than maxChangedLines', () => {
  const result = check([change('src/app.ts', { added: 100, removed: 21 })]);
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((reason) => reason.includes('121 lines changed')));
});

test('checkScope refuses a file matching handsOff', () => {
  const result = check([change('src/app.ts'), change('src/vendor/lib.ts')]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.reasons, [
    'src/vendor/lib.ts is hands-off',
    "src/vendor/lib.ts is outside the ticket's file src/app.ts",
  ]);
});

test('checkScope refuses a deleted file', () => {
  const result = check([change('src/app.ts'), change('src/old.ts', { status: 'deleted' })]);
  assert.deepEqual(result.reasons, [
    'src/old.ts is deleted',
    "src/old.ts is outside the ticket's file src/app.ts",
  ]);
});

test('checkScope refuses package.json, lockfiles, tsconfig, eslint config, .github and .env files', () => {
  const paths = [
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'tsconfig.json',
    'tsconfig.build.json',
    'eslint.config.js',
    '.eslintrc.json',
    '.github/workflows/ci.yml',
    '.env',
    '.env.local',
  ];
  for (const path of paths) {
    const result = check([change(path)], '', { file: path });
    assert.equal(result.ok, false, path);
    assert.deepEqual(result.reasons, [`${path} is config, a lockfile or a secret file`], path);
  }
});

test('checkScope does not treat ordinary source files as config', () => {
  assert.equal(check([change('src/eslint-helper.ts')], '', { file: 'src/eslint-helper.ts' }).ok, true);
});

test('checkScope refuses a test file that removes more lines than it adds', () => {
  const result = check([change('test/app.test.ts', { added: 1, removed: 5 })], '', { file: 'test/app.test.ts' });
  assert.deepEqual(result.reasons, ['test/app.test.ts removes more test lines than it adds']);
});

test('checkScope allows a test file that adds more lines than it removes', () => {
  const result = check([change('test/app.test.ts', { added: 5, removed: 1 })], '', { file: 'test/app.test.ts' });
  assert.equal(result.ok, true);
});

test('checkScope refuses a diff that adds each suppression', () => {
  const tokens = ['NOSONAR', 'eslint-disable', '@ts-ignore', '@ts-expect-error', '@ts-nocheck'];
  for (const token of tokens) {
    const result = check([change('src/app.ts')], `+// ${token}\n`);
    assert.equal(result.ok, false, token);
    assert.deepEqual(result.reasons, [`the change adds a suppression (${token})`], token);
  }
});

test('checkScope ignores a suppression that is only removed', () => {
  assert.equal(check([change('src/app.ts')], '-// @ts-ignore\n').ok, true);
});

test('checkScope refuses when the ticket file is not among the changes', () => {
  const result = check([change('src/other.ts')], '', { file: 'src/app.ts' });
  assert.deepEqual(result.reasons, [
    "the ticket's file src/app.ts is not among the changes",
    "src/other.ts is outside the ticket's file src/app.ts",
  ]);
});

test('checkScope accepts Windows-style paths in changes and the ticket', () => {
  const result = check([change('src\\app.ts')], '', { file: 'src/app.ts' });
  assert.equal(result.ok, true);
});

test('checkScope reports every reason, not just the first', () => {
  const result = check(
    [change('src/vendor/x.ts', { status: 'deleted' }), change('package.json')],
    '+// NOSONAR\n',
  );
  assert.equal(result.ok, false);
  assert.equal(result.reasons.length, 7);
});
