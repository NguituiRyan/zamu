import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';

async function withConfigFile(contents: string, run: (path: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-config-'));
  try {
    const path = join(dir, 'zamu.config.json');
    await writeFile(path, contents, 'utf8');
    await run(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const MINIMAL = {
  target: { repo: 'owner/zamu' },
  sonar: { organization: 'acme', projectKey: 'acme_zamu' },
};

test('loadConfig fills every default from a minimal file', async () => {
  await withConfigFile(JSON.stringify(MINIMAL), async (path) => {
    assert.deepEqual(await loadConfig(path, {}), {
      target: { repo: 'owner/zamu', nightBranch: 'night-shift', workspace: '.zamu/workspace', install: [], checks: [] },
      sonar: { host: 'https://sonarcloud.io', organization: 'acme', projectKey: 'acme_zamu' },
      shift: { hours: 7, maxUsd: 5, patrolMinutes: 10, maxAttempts: 2 },
      limits: { maxFiles: 3, maxChangedLines: 120, handsOff: [] },
      tirion: { command: 'tirion', model: 'claude-haiku-5-5', providerProfile: 'anthropic', timeoutSeconds: 900 },
      agents: { model: 'anthropic:claude-haiku-5-5' },
    });
  });
});

test('loadConfig reads every field the file sets', async () => {
  const full = {
    target: {
      repo: 'owner/zamu',
      nightBranch: 'nightly/zamu',
      workspace: 'work',
      install: ['npm.cmd ci'],
      checks: [['npm.cmd', 'test']],
    },
    sonar: { host: 'https://sonar.example', organization: 'acme', projectKey: 'acme_zamu' },
    shift: { hours: 4, maxUsd: 1.25, patrolMinutes: 5, maxAttempts: 3 },
    limits: { maxFiles: 2, maxChangedLines: 80, handsOff: ['docs/**'] },
    tirion: { command: 'tirion-dev', model: 'm', providerProfile: 'p', timeoutSeconds: 60 },
    agents: { model: 'anthropic:m' },
  };
  await withConfigFile(JSON.stringify(full), async (path) => {
    assert.deepEqual(await loadConfig(path, {}), full);
  });
});

test('loadConfig reports every problem in one error', async () => {
  const broken = {
    target: { repo: 'nope' },
    shift: { maxUsd: -1, maxAttempts: 1.5 },
    limits: { handsOff: 'docs/**' },
    tirion: { extra: 1 },
    surprise: true,
  };
  await withConfigFile(JSON.stringify(broken), async (path) => {
    await assert.rejects(loadConfig(path, {}), (error: unknown) => {
      const message = (error as Error).message;
      for (const part of [
        'problem(s)',
        'target.repo must look like "owner/name"',
        'sonar.organization is required',
        'sonar.projectKey is required',
        'shift.maxUsd must be a positive number',
        'shift.maxAttempts must be a positive whole number',
        'limits.handsOff must be a list of strings',
        'tirion.extra is not a known setting',
        'surprise is not a known setting',
      ]) {
        assert.ok(message.includes(part), `missing: ${part}`);
      }
      return true;
    });
  });
});

test('loadConfig reads every target.tests key the file sets', async () => {
  const tests = {
    dir: 'test',
    include: ['src/**/*.ts'],
    exclude: ['src/cli.ts'],
    minUncovered: 4,
    maxLines: 100,
    coverage: ['npm.cmd', 'run', 'coverage'],
    example: 'test/covered.test.ts',
  };
  await withConfigFile(JSON.stringify({ ...MINIMAL, target: { repo: 'owner/zamu', tests } }), async (path) => {
    assert.deepEqual((await loadConfig(path, {})).target.tests, tests);
  });
});

test('loadConfig fills the target.tests defaults', async () => {
  await withConfigFile(JSON.stringify({ ...MINIMAL, target: { repo: 'owner/zamu', tests: { dir: 'test' } } }), async (path) => {
    assert.deepEqual((await loadConfig(path, {})).target.tests, {
      dir: 'test',
      include: [],
      exclude: [],
      minUncovered: 8,
      maxLines: 250,
      coverage: [],
    });
  });
});

test('loadConfig rejects an unknown target.tests key and a wrong-type value', async () => {
  const broken = { ...MINIMAL, target: { repo: 'owner/zamu', tests: { dir: 'test', bogus: 1, minUncovered: 'many' } } };
  await withConfigFile(JSON.stringify(broken), async (path) => {
    await assert.rejects(loadConfig(path, {}), (error: unknown) => {
      const message = (error as Error).message;
      assert.ok(message.includes('target.tests.bogus is not a known setting'), message);
      assert.ok(message.includes('target.tests.minUncovered must be a positive whole number'), message);
      return true;
    });
  });
});

test('loadConfig refuses a file that holds a secret from the environment', async () => {
  const leaky = { ...MINIMAL, target: { repo: 'owner/zamu', workspace: 'sq-secret-123' } };
  await withConfigFile(JSON.stringify(leaky), async (path) => {
    await assert.rejects(loadConfig(path, { SONAR_TOKEN: 'sq-secret-123' }), (error: unknown) => {
      const message = (error as Error).message;
      assert.match(message, /holds a secret value \(SONAR_TOKEN\)/);
      assert.doesNotMatch(message, /sq-secret-123/);
      return true;
    });
  });
});

test('loadConfig rejects text that is not JSON', async () => {
  await withConfigFile('{ nope', async (path) => {
    await assert.rejects(loadConfig(path, {}), /is not valid JSON/);
  });
});
