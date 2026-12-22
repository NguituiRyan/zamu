import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.ts';

const EXAMPLE = fileURLToPath(new URL('../zamu.config.example.json', import.meta.url));

type Section = Record<string, unknown> | undefined;

function keysOf(section: Section): string[] {
  return Object.keys(section ?? {}).sort();
}

test('zamu.config.example.json lists every key and loads with loadConfig', async () => {
  const raw = JSON.parse(await readFile(EXAMPLE, 'utf8')) as Record<string, Section>;
  assert.deepEqual(keysOf(raw), ['agents', 'limits', 'shift', 'sonar', 'target', 'tirion']);
  assert.deepEqual(keysOf(raw.target), ['checks', 'install', 'nightBranch', 'repo', 'workspace']);
  assert.deepEqual(keysOf(raw.sonar), ['host', 'organization', 'projectKey']);
  assert.deepEqual(keysOf(raw.shift), ['hours', 'maxAttempts', 'maxUsd', 'patrolMinutes']);
  assert.deepEqual(keysOf(raw.limits), ['handsOff', 'maxChangedLines', 'maxFiles']);
  assert.deepEqual(keysOf(raw.tirion), ['command', 'model', 'providerProfile', 'timeoutSeconds']);
  assert.deepEqual(keysOf(raw.agents), ['model']);

  const config = await loadConfig(EXAMPLE, {});
  assert.equal(config.target.repo, 'your-name/your-repo');
  assert.equal(config.target.nightBranch, 'night-shift');
  assert.deepEqual(config.shift, { hours: 7, maxUsd: 5, patrolMinutes: 10, maxAttempts: 2 });
  assert.deepEqual(config.limits, { maxFiles: 3, maxChangedLines: 120, handsOff: [] });
  assert.deepEqual(config.tirion, {
    command: 'tirion',
    model: 'claude-haiku-5-5',
    providerProfile: 'anthropic',
    timeoutSeconds: 900,
  });
});
