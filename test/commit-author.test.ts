import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/exec.ts';
import { createWorkspace } from '../src/workspace.ts';

// The commit path is local git only (no push, fetch or clone), so it runs here in a fresh repository.
test('a commit by the crew is authored by the night crew address, not a personal one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-author-'));
  try {
    await run(['git', 'init', '-q'], { cwd: dir });
    await writeFile(join(dir, 'a.txt'), 'hello\n');
    const workspace = createWorkspace({
      exec: run,
      dir,
      repo: { url: 'unused' },
      nightBranch: 'zamu/nights',
    });
    await workspace.commit('Fix the thing', ['a.txt']);
    const author = await run(['git', 'log', '-1', '--format=%an <%ae>'], { cwd: dir });
    assert.equal(author.stdout.trim(), 'Zamu Night Crew <zamu@night-crew.invalid>');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
