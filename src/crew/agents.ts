import {
  agent,
  createOmega,
  createProviderFromModel,
  jsonObjectOutput,
  type ModelProvider,
  type OmegaApp,
} from '@future-agi/omega-core';
import type { ZamuConfig } from '../config.ts';
import type { IssueGroup, ScoutAnswer } from './plan.ts';

export interface Prices {
  inPerMillion: number;
  outPerMillion: number;
  cacheReadPerMillion: number;
  cacheWritePerMillion: number;
}

// Dollars per million tokens for claude-haiku-5-5. Config can override any of them.
export const HAIKU_PRICES: Readonly<Prices> = {
  inPerMillion: 0.1,
  outPerMillion: 0.5,
  cacheReadPerMillion: 0.01,
  cacheWritePerMillion: 0.125,
};

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
}

export interface Spend {
  add(usage: TokenUsage): void;
  usd(): number;
  calls(): number;
}

export function usageCostUsd(usage: TokenUsage, prices: Prices): number {
  const cost = (tokens: number | undefined, rate: number): number => ((tokens ?? 0) * rate) / 1_000_000;
  return (
    cost(usage.inputTokens, prices.inPerMillion) +
    cost(usage.outputTokens, prices.outPerMillion) +
    cost(usage.cacheReadInputTokens, prices.cacheReadPerMillion) +
    cost(usage.cacheWriteInputTokens, prices.cacheWritePerMillion)
  );
}

export function createSpend(prices: Prices): Spend {
  let total = 0;
  let count = 0;
  return {
    add(usage) {
      total += usageCostUsd(usage, prices);
      count += 1;
    },
    usd() {
      return total;
    },
    calls() {
      return count;
    },
  };
}

// Wraps a provider so every model call adds its usage to the spend. The wrapper copies id and
// supports and leaves stream out, as the Omega notes describe.
export function meterProvider(provider: ModelProvider, spend: Spend): ModelProvider {
  return {
    id: provider.id,
    supports: provider.supports,
    async generate(request) {
      const response = await provider.generate(request);
      spend.add(response.usage ?? {});
      return response;
    },
  };
}

export interface InspectAnswer {
  verdict: 'approve' | 'send_back' | 'park';
  reason: string;
}

export interface ClerkAnswer {
  headline: string;
  opening: string;
}

export interface Crew {
  scout(groups: readonly IssueGroup[]): Promise<ScoutAnswer>;
  inspect(evidence: Record<string, unknown>): Promise<InspectAnswer>;
  clerk(facts: Record<string, unknown>): Promise<ClerkAnswer>;
  spendUsd(): number;
  // The runtime and inspector that a ticket attempt runs on, so its model calls count in the same spend.
  runtime: OmegaApp['runtime'];
  inspector: ReturnType<typeof agent>;
}

export interface CrewOptions {
  config: ZamuConfig;
  // Tests pass a scripted provider. Without one, the model named in config is used.
  provider?: ModelProvider;
  prices?: Partial<Prices>;
}

const SCOUT_INSTRUCTIONS = [
  'You triage SonarQube issue groups for an unattended overnight cleanup.',
  'You get numbered groups: n, file, rule, count, debtMinutes and messages.',
  'Pick the groups that can be fixed mechanically without changing behaviour, best first.',
  'Prefer mechanical changes that cannot alter behaviour. Give each pick a risk: low, medium or high.',
  'High risk means leave it for a person, so do not pick it.',
  'Give each pick a one-line hint for whoever fixes it.',
].join('\n');

const INSPECTOR_INSTRUCTIONS = [
  'You review one automated fix to a SonarQube issue before it is merged.',
  'You get the ticket, the diff, the check results and SonarQube verdict and issues.',
  'Answer approve, send_back or park, with a reason.',
  'Look for changed behaviour, unrelated edits, and fixes that only hide the issue (suppressions, disabled checks).',
  'Say send_back only with one concrete instruction for the fix.',
  'For a tests ticket (Kind: tests in the input) the change adds tests, not a fix. Approve when the tests would fail if the code were wrong. Send back when an expected value is copied from the implementation instead of reasoned, when an assertion passes whatever the code does, or when a mock replaces the very thing under test.',
  'For issue tickets nothing changes.',
].join('\n');

const CLERK_INSTRUCTIONS = [
  'You write the opening lines of the morning report for an overnight code-cleanup shift.',
  'You get the night facts as JSON.',
  'Answer headline and opening. Opening is at most 60 words; dry humour is allowed.',
  'Do not use any number that is not in the facts.',
].join('\n');

const SCOUT_OUTPUT = jsonObjectOutput({
  picks: [
    {
      n: 'integer',
      risk: { type: 'string', enum: ['low', 'medium', 'high'] },
      hint: 'string',
    },
  ],
});

const INSPECTOR_OUTPUT = jsonObjectOutput({
  verdict: { type: 'string', enum: ['approve', 'send_back', 'park'] },
  reason: 'string',
});

const CLERK_OUTPUT = jsonObjectOutput({
  headline: 'string',
  opening: 'string',
});

// The output schema has already checked the reply, so the cast only names its shape.
async function ask<T>(app: OmegaApp, name: string, input: unknown): Promise<T> {
  const result = await app.runJson(name, JSON.stringify(input));
  return result.value as unknown as T;
}

function mergePrices(overrides: Partial<Prices> | undefined): Prices {
  return { ...HAIKU_PRICES, ...overrides };
}

export function createCrew(options: CrewOptions): Crew {
  const provider = options.provider ?? createProviderFromModel(options.config.agents.model);
  const spend = createSpend(mergePrices(options.prices));
  const model = provider.id;

  const scout = agent({
    id: 'scout',
    name: 'Scout',
    model,
    instructions: SCOUT_INSTRUCTIONS,
    tools: [],
    output: SCOUT_OUTPUT,
  });
  const inspector = agent({
    id: 'inspector',
    name: 'Inspector',
    model,
    instructions: INSPECTOR_INSTRUCTIONS,
    tools: [],
    output: INSPECTOR_OUTPUT,
  });
  const clerk = agent({
    id: 'clerk',
    name: 'Clerk',
    model,
    instructions: CLERK_INSTRUCTIONS,
    tools: [],
    output: CLERK_OUTPUT,
  });

  const app = createOmega({
    providers: [meterProvider(provider, spend)],
    agents: [scout, inspector, clerk],
  });

  return {
    scout: (groups) =>
      ask<ScoutAnswer>(app, 'scout', {
        groups: groups.map((group) => ({
          n: group.n,
          file: group.file,
          rule: group.rule,
          count: group.count,
          debtMinutes: group.debtMinutes,
          messages: group.messages,
        })),
      }),
    inspect: (evidence) => ask<InspectAnswer>(app, 'inspector', evidence),
    clerk: (facts) => ask<ClerkAnswer>(app, 'clerk', facts),
    spendUsd: () => spend.usd(),
    runtime: app.runtime,
    inspector,
  };
}
