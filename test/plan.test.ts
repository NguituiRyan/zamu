import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ZamuConfig } from '../src/config.ts';
import { groupIssues, MAX_GROUP_ISSUES, planNight, type IssueGroup } from '../src/crew/plan.ts';
import type { SonarIssue } from '../src/sonar.ts';

function config(handsOff: string[] = []): ZamuConfig {
  return {
    target: {
      repo: 'owner/name',
      nightBranch: 'night-shift',
      workspace: '.zamu/workspace',
      install: [],
      checks: [],
    },
    sonar: { host: 'https://sonarcloud.io', organization: 'org', projectKey: 'proj' },
    shift: { hours: 7, maxUsd: 5, patrolMinutes: 10, maxAttempts: 2 },
    limits: { maxFiles: 3, maxChangedLines: 120, handsOff },
    tirion: { command: 'tirion', model: 'claude-haiku-5-5', providerProfile: 'anthropic', timeoutSeconds: 900 },
    agents: { model: 'scripted' },
  };
}

function issue(key: string, file: string, rule: string, debtMinutes = 5): SonarIssue {
  return {
    key,
    rule,
    file,
    line: 3,
    message: `${rule} in ${file}`,
    severity: 'MINOR',
    type: 'CODE_SMELL',
    debtMinutes,
  };
}

test('groups issues by rule and file, sorted, with stable ids and debt totals', () => {
  const groups = groupIssues(
    [
      issue('1', 'src/b.ts', 'typescript:S1116', 5),
      issue('2', 'src/a.ts', 'typescript:S7735', 10),
      issue('3', 'src/a.ts', 'typescript:S7735', 10),
      issue('4', 'src/a.ts', 'typescript:S1116', 5),
    ],
    config(),
  );

  assert.deepEqual(
    groups.map((group) => [group.n, group.file, group.rule, group.count, group.debtMinutes]),
    [
      [1, 'src/a.ts', 'typescript:S1116', 1, 5],
      [2, 'src/a.ts', 'typescript:S7735', 2, 20],
      [3, 'src/b.ts', 'typescript:S1116', 1, 5],
    ],
  );
  assert.equal(groups[1]?.id, 'typescript:S7735@src/a.ts');
});

test('drops hands-off files, non-source files and oversized groups', () => {
  const big = Array.from({ length: MAX_GROUP_ISSUES + 1 }, (_, index) =>
    issue(`big-${index}`, 'src/big.ts', 'typescript:S1192'),
  );
  const groups = groupIssues(
    [
      issue('1', 'src/guarded/x.ts', 'typescript:S1116'),
      issue('2', 'README.md', 'docs:S1'),
      issue('3', 'src/decl.d.ts', 'typescript:S1116'),
      issue('4', 'src/ok.ts', 'typescript:S1116'),
      ...big,
    ],
    config(['src/guarded/*.ts']),
  );

  assert.deepEqual(
    groups.map((group) => group.file),
    ['src/ok.ts'],
  );
});

test('keeps the scout order when its answer is usable and drops high-risk picks', async () => {
  const tickets = await planNight({
    nightId: 'night-1',
    config: config(),
    issues: [issue('1', 'src/a.ts', 'typescript:S1116'), issue('2', 'src/b.ts', 'typescript:S7735', 30)],
    ask: async (groups: readonly IssueGroup[]) => ({
      picks: [
        { n: 2, risk: 'low', hint: 'use const' },
        { n: 1, risk: 'high', hint: 'rewrite' },
        { n: 9, risk: 'low', hint: 'unknown group' },
      ],
    }),
  });

  assert.equal(tickets.length, 1);
  assert.equal(tickets[0]?.id, 'T-001');
  assert.equal(tickets[0]?.file, 'src/b.ts');
  assert.equal(tickets[0]?.hint, 'use const');
  assert.equal(tickets[0]?.status, 'todo');
  assert.equal(tickets[0]?.branch, 'zamu/night-1/t-001-typescript-s7735-src-b-ts');
});

test('falls back to debt order when the scout answer is unusable', async () => {
  const issues = [issue('1', 'src/a.ts', 'typescript:S1116', 5), issue('2', 'src/b.ts', 'typescript:S7735', 30)];
  const answers: unknown[] = [
    'not json object',
    { picks: 'nope' },
    { picks: [{ n: 99, risk: 'low', hint: 'x' }] },
  ];

  for (const answer of answers) {
    const tickets = await planNight({ nightId: 'n', config: config(), issues, ask: async () => answer });
    assert.deepEqual(
      tickets.map((ticket) => ticket.file),
      ['src/b.ts', 'src/a.ts'],
    );
    assert.equal(tickets[0]?.hint, undefined);
  }
});

test('falls back to debt order when the scout call throws', async () => {
  const tickets = await planNight({
    nightId: 'n',
    config: config(),
    issues: [issue('1', 'src/a.ts', 'typescript:S1116')],
    ask: async () => {
      throw new Error('network down');
    },
  });
  assert.deepEqual(
    tickets.map((ticket) => ticket.id),
    ['T-001'],
  );
});

test('builds no tickets and does not ask the scout when nothing is left to fix', async () => {
  let asked = false;
  const tickets = await planNight({
    nightId: 'n',
    config: config(),
    issues: [issue('1', 'README.md', 'docs:S1')],
    ask: async () => {
      asked = true;
      return { picks: [] };
    },
  });
  assert.deepEqual(tickets, []);
  assert.equal(asked, false);
});
