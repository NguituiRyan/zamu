import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModelProvider, ModelResponse } from '@future-agi/omega-core';
import type { ZamuConfig } from '../src/config.ts';
import {
  createCrew,
  HAIKU_PRICES,
  usageCostUsd,
  type TokenUsage,
} from '../src/crew/agents.ts';
import type { IssueGroup } from '../src/crew/plan.ts';

interface Reply {
  content: string;
  usage: TokenUsage;
}

// A provider that answers from a script and records the requests it saw. It needs no network
// and no key, so tests can run anywhere.
function scripted(replies: Reply[]): ModelProvider {
  let next = 0;
  return {
    id: 'scripted',
    supports: ['text'],
    async generate() {
      const reply = replies[next] ?? { content: '{}', usage: {} };
      next += 1;
      return { content: reply.content, usage: reply.usage } as ModelResponse;
    },
  };
}

function config(): ZamuConfig {
  return {
    target: { repo: 'owner/name', nightBranch: 'night-shift', workspace: '.zamu/workspace', install: [], checks: [] },
    sonar: { host: 'https://sonarcloud.io', organization: 'org', projectKey: 'proj' },
    shift: { hours: 7, maxUsd: 5, patrolMinutes: 10, maxAttempts: 2 },
    limits: { maxFiles: 3, maxChangedLines: 120, handsOff: [] },
    tirion: { command: 'tirion', model: 'claude-haiku-5-5', providerProfile: 'anthropic', timeoutSeconds: 900 },
    agents: { model: 'anthropic:claude-haiku-5-5' },
  };
}

const groups: IssueGroup[] = [
  {
    id: 'typescript:S1116@src/a.ts',
    n: 1,
    file: 'src/a.ts',
    rule: 'typescript:S1116',
    count: 1,
    debtMinutes: 5,
    messages: ['Remove this extra semicolon.'],
    issues: [],
  },
];

test('prices a call from its token counts, with cache tokens at their own rates', () => {
  const usage: TokenUsage = {
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadInputTokens: 1_000_000,
    cacheWriteInputTokens: 1_000_000,
  };
  const cost = usageCostUsd(usage, HAIKU_PRICES);
  assert.ok(Math.abs(cost - (0.1 + 0.5 + 0.01 + 0.125)) < 1e-9);
});

test('scout answer comes back parsed from the model reply', async () => {
  const provider = scripted([
    { content: JSON.stringify({ picks: [{ n: 1, risk: 'low', hint: 'drop the semicolon' }] }), usage: {} },
  ]);
  const crew = createCrew({ config: config(), provider });

  const answer = await crew.scout(groups);
  assert.deepEqual(answer, { picks: [{ n: 1, risk: 'low', hint: 'drop the semicolon' }] });
});

test('inspector and clerk answers come back parsed', async () => {
  const provider = scripted([
    { content: JSON.stringify({ verdict: 'send_back', reason: 'keep the comment' }), usage: {} },
    { content: JSON.stringify({ headline: 'Quiet night', opening: 'Two tickets, both quiet.' }), usage: {} },
  ]);
  const crew = createCrew({ config: config(), provider });

  assert.deepEqual(await crew.inspect({ ticket: 'T-001' }), { verdict: 'send_back', reason: 'keep the comment' });
  assert.deepEqual(await crew.clerk({ landed: 2 }), { headline: 'Quiet night', opening: 'Two tickets, both quiet.' });
});

test('spend adds up every call at the default prices', async () => {
  const oneMillionIn: TokenUsage = { inputTokens: 1_000_000, outputTokens: 0 };
  const provider = scripted([
    { content: JSON.stringify({ picks: [] }), usage: oneMillionIn },
    { content: JSON.stringify({ picks: [] }), usage: oneMillionIn },
  ]);
  const crew = createCrew({ config: config(), provider });

  await crew.scout(groups);
  await crew.scout(groups);
  assert.ok(Math.abs(crew.spendUsd() - 0.2) < 1e-9);
});

test('config prices override the defaults', async () => {
  const provider = scripted([
    { content: JSON.stringify({ picks: [] }), usage: { inputTokens: 1_000_000 } },
  ]);
  const crew = createCrew({ config: config(), provider, prices: { inPerMillion: 2 } });

  await crew.scout(groups);
  assert.ok(Math.abs(crew.spendUsd() - 2) < 1e-9);
});
