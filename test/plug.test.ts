import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPlugTest } from '../rehearsal/pull-the-plug.ts';

// Runs the whole plug test: a real night in a temporary folder, killed mid-fix and started again.
// It needs git and node only; the stand-ins make no network calls and use no keys.
test('the plug test pulls the plug mid-fix and the night still finishes with every check passing', { timeout: 15 * 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'zamu-plug-test-'));
  try {
    const lines: string[] = [];
    const result = await runPlugTest(root, (line) => lines.push(line));
    const failed = result.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.detail}`);
    assert.deepEqual(failed, []);
    assert.equal(result.ok, true);
    assert.ok(lines.some((line) => line.includes('Stand-ins in this rehearsal')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
