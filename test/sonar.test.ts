import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSonar,
  parseEffort,
  type SonarFetch,
  type SonarRequestInit,
} from '../src/sonar.ts';

const HOST = 'https://sonar.example/';
const TOKEN = 'secret-token';

type Reply = { status?: number; body?: unknown } | Error;

interface Call {
  url: URL;
  authorization: string | undefined;
}

// Each route answers its calls in order; the last reply repeats once the queue is down to it.
function routedFetch(routes: Record<string, Reply[]>): { fetch: SonarFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: SonarFetch = async (url: string, init: SonarRequestInit) => {
    const target = new URL(url);
    calls.push({ url: target, authorization: init.headers.Authorization });
    const queue = routes[target.pathname];
    if (!queue || queue.length === 0) throw new Error(`no route for ${target.pathname}`);
    const reply = queue.length > 1 ? queue.shift() : queue[0];
    if (reply === undefined) throw new Error('empty route');
    if (reply instanceof Error) throw reply;
    return { status: reply.status ?? 200, json: async () => reply.body };
  };
  return { fetch, calls };
}

function harness(routes: Record<string, Reply[]>) {
  const { fetch, calls } = routedFetch(routes);
  const delays: number[] = [];
  const sonar = createSonar({
    host: HOST,
    token: TOKEN,
    organization: 'acme',
    projectKey: 'zamu',
    fetch,
    sleep: async (ms) => {
      delays.push(ms);
    },
  });
  return { sonar, calls, delays };
}

function issue(key: string, component: string, effort?: string) {
  return {
    key,
    rule: 'typescript:S3358',
    component,
    line: 7,
    message: 'Extract this nested ternary',
    severity: 'MAJOR',
    type: 'CODE_SMELL',
    effort,
  };
}

function pullRequests(sha: string) {
  return {
    body: {
      pullRequests: [
        {
          key: '42',
          commit: { sha },
          analysisDate: '2025-01-02T00:00:00+0000',
          status: { qualityGateStatus: 'OK' },
        },
      ],
    },
  };
}

const measuresBody = {
  component: {
    measures: [
      { metric: 'violations', value: '12' },
      { metric: 'sqale_index', value: '340' },
      { metric: 'ncloc', value: '5000' },
      { metric: 'coverage', value: '81.5' },
    ],
  },
};

test('openIssues follows paging until paging.total is reached', async () => {
  const { sonar, calls } = harness({
    '/api/issues/search': [
      { body: { paging: { total: 3 }, issues: [issue('A', 'zamu:src/a.ts'), issue('B', 'zamu:src/b.ts')] } },
      { body: { paging: { total: 3 }, issues: [issue('C', 'zamu:src/c.ts')] } },
    ],
  });
  const issues = await sonar.openIssues();
  assert.deepEqual(
    issues.map((item) => item.key),
    ['A', 'B', 'C'],
  );
  assert.deepEqual(
    calls.map((call) => call.url.searchParams.get('p')),
    ['1', '2'],
  );
  const first = calls[0]?.url.searchParams;
  assert.equal(first?.get('componentKeys'), 'zamu');
  assert.equal(first?.get('organization'), 'acme');
  assert.equal(first?.get('resolved'), 'false');
  assert.equal(first?.get('ps'), '500');
});

test('openIssues maps fields, strips the project prefix and reads effort', async () => {
  const { sonar } = harness({
    '/api/issues/search': [
      {
        body: {
          paging: { total: 2 },
          issues: [issue('A', 'zamu:src/a.ts', '1h30min'), issue('B', 'src/b.ts')],
        },
      },
    ],
  });
  const [first, second] = await sonar.openIssues();
  assert.deepEqual(first, {
    key: 'A',
    rule: 'typescript:S3358',
    file: 'src/a.ts',
    line: 7,
    message: 'Extract this nested ternary',
    severity: 'MAJOR',
    type: 'CODE_SMELL',
    debtMinutes: 90,
  });
  assert.equal(second?.file, 'src/b.ts');
  assert.equal(second?.debtMinutes, 0);
});

test('parseEffort turns SonarQube effort text into minutes', () => {
  assert.equal(parseEffort('5min'), 5);
  assert.equal(parseEffort('1h30min'), 90);
  assert.equal(parseEffort('2h'), 120);
  assert.equal(parseEffort(undefined), 0);
  assert.equal(parseEffort(''), 0);
  assert.equal(parseEffort('garbage'), 0);
});

test('pullRequestAnalysis returns the analysis for the key, or undefined', async () => {
  const { sonar } = harness({
    '/api/project_pull_requests/list': [
      {
        body: {
          pullRequests: [
            { key: '41', commit: { sha: 'aaa' }, analysisDate: '2025-01-01T00:00:00+0000', status: { qualityGateStatus: 'OK' } },
            { key: '42', commit: { sha: 'bbb' }, analysisDate: '2025-01-02T00:00:00+0000', status: { qualityGateStatus: 'ERROR' } },
          ],
        },
      },
    ],
  });
  assert.deepEqual(await sonar.pullRequestAnalysis('42'), {
    sha: 'bbb',
    analysedAt: '2025-01-02T00:00:00+0000',
    gate: 'ERROR',
  });
  assert.equal(await sonar.pullRequestAnalysis('99'), undefined);
});

test('waitForGate keeps polling past other shas and returns the gate on the third poll', async () => {
  const { sonar, calls, delays } = harness({
    '/api/project_pull_requests/list': [
      pullRequests('old'),
      pullRequests('other'),
      pullRequests('wanted'),
    ],
    '/api/qualitygates/project_status': [
      {
        body: {
          projectStatus: {
            status: 'OK',
            conditions: [
              { metricKey: 'new_coverage', status: 'OK', actualValue: '90', errorThreshold: '80' },
            ],
          },
        },
      },
    ],
    '/api/issues/search': [
      { body: { paging: { total: 1 }, issues: [issue('P1', 'zamu:src/x.ts')] } },
    ],
  });
  const outcome = await sonar.waitForGate({
    pr: '42',
    sha: 'wanted',
    timeoutMs: 60_000,
    pollMs: 10_000,
  });
  assert.equal(calls.filter((call) => call.url.pathname.endsWith('list')).length, 3);
  assert.deepEqual(delays, [10_000, 10_000]);
  if (outcome.status === 'TIMEOUT') assert.fail('expected the gate, not a timeout');
  assert.equal(outcome.status, 'OK');
  assert.deepEqual(outcome.conditions, [
    { metric: 'new_coverage', status: 'OK', actual: '90', threshold: '80' },
  ]);
  assert.deepEqual(
    outcome.issues.map((item) => item.file),
    ['src/x.ts'],
  );
  assert.equal(outcome.url, 'https://sonar.example/summary/new_code?id=zamu&pullRequest=42');
});

test('waitForGate reports ERROR when the project status is not OK', async () => {
  const { sonar } = harness({
    '/api/project_pull_requests/list': [pullRequests('wanted')],
    '/api/qualitygates/project_status': [{ body: { projectStatus: { status: 'ERROR' } } }],
    '/api/issues/search': [{ body: { paging: { total: 0 }, issues: [] } }],
  });
  const outcome = await sonar.waitForGate({ pr: '42', sha: 'wanted', timeoutMs: 1_000, pollMs: 100 });
  if (outcome.status === 'TIMEOUT') assert.fail('expected the gate, not a timeout');
  assert.equal(outcome.status, 'ERROR');
  assert.deepEqual(outcome.conditions, []);
});

test('waitForGate returns TIMEOUT when the sha never appears', async () => {
  const { sonar, calls, delays } = harness({
    '/api/project_pull_requests/list': [pullRequests('other')],
  });
  const outcome = await sonar.waitForGate({
    pr: '42',
    sha: 'wanted',
    timeoutMs: 25_000,
    pollMs: 10_000,
  });
  assert.deepEqual(outcome, { status: 'TIMEOUT' });
  assert.equal(calls.length, 4);
  assert.deepEqual(delays, [10_000, 10_000, 5_000]);
});

test('a 401 fails at once with a message that does not contain the token', async () => {
  const { sonar, calls, delays } = harness({
    '/api/measures/component': [{ status: 401, body: { errors: [{ msg: 'Unauthorized' }] } }],
  });
  await assert.rejects(sonar.totals(), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /HTTP 401/);
    assert.equal(error.message.includes(TOKEN), false);
    return true;
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(delays, []);
  assert.equal(calls[0]?.authorization, `Bearer ${TOKEN}`);
});

test('a network error is retried after a backoff', async () => {
  const { sonar, delays } = harness({
    '/api/measures/component': [new Error('socket hang up'), { body: measuresBody }],
  });
  assert.deepEqual(await sonar.totals(), { issues: 12, debtMinutes: 340, lines: 5000, coverage: 81.5 });
  assert.deepEqual(delays, [1_000]);
});

test('429 and 5xx responses are retried with growing backoff', async () => {
  const { sonar, delays } = harness({
    '/api/measures/component': [{ status: 429 }, { status: 503 }, { status: 500 }, { body: measuresBody }],
  });
  assert.equal((await sonar.totals()).issues, 12);
  assert.deepEqual(delays, [1_000, 2_000, 4_000]);
});

test('retries cap the backoff at 60 seconds and give up after 30 minutes', async () => {
  const { sonar, delays } = harness({
    '/api/measures/component': [new Error('network down')],
  });
  await assert.rejects(sonar.totals(), /30 minutes/);
  assert.equal(Math.max(...delays), 60_000);
  const waited = delays.reduce((sum, ms) => sum + ms, 0);
  assert.ok(waited <= 30 * 60_000, `waited ${waited} ms`);
  assert.ok(waited > 30 * 60_000 - 60_000, `waited ${waited} ms`);
});

test('totals reads violations, debt and lines from the measures', async () => {
  const { sonar, calls } = harness({
    '/api/measures/component': [{ body: measuresBody }],
  });
  assert.deepEqual(await sonar.totals(), { issues: 12, debtMinutes: 340, lines: 5000, coverage: 81.5 });
  assert.equal(calls[0]?.url.searchParams.get('component'), 'zamu');
  assert.equal(calls[0]?.url.searchParams.get('metricKeys'), 'violations,sqale_index,ncloc,coverage');
});
