import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLessons, RECALL_LIMIT } from '../src/lessons.ts';

async function withLessonsFile(run: (path: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-lessons-'));
  try {
    await run(join(dir, 'memory.json'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('recalls the notes for one rule in one repo, newest first, up to the limit', async () => {
  await withLessonsFile(async (path) => {
    const lessons = createLessons(path);
    for (let index = 1; index <= RECALL_LIMIT + 1; index += 1) {
      await lessons.remember({
        rule: 'typescript:S1116',
        outcome: 'landed',
        note: `note ${index}`,
        repo: 'owner/name',
      });
    }

    const notes = await lessons.recall('typescript:S1116', 'owner/name');
    assert.equal(notes.length, RECALL_LIMIT);
    assert.equal(notes[0], 'landed: note 4');
  });
});

test('keeps rules and repos apart', async () => {
  await withLessonsFile(async (path) => {
    const lessons = createLessons(path);
    await lessons.remember({ rule: 'typescript:S1116', outcome: 'parked', note: 'a', repo: 'owner/name' });
    await lessons.remember({ rule: 'typescript:S7735', outcome: 'parked', note: 'b', repo: 'owner/name' });
    await lessons.remember({ rule: 'typescript:S1116', outcome: 'parked', note: 'c', repo: 'other/repo' });

    assert.deepEqual(await lessons.recall('typescript:S1116', 'owner/name'), ['parked: a']);
    assert.deepEqual(await lessons.recall('typescript:S1116', 'nobody/none'), []);
  });
});

test('reads notes saved by an earlier instance on the same file', async () => {
  await withLessonsFile(async (path) => {
    await createLessons(path).remember({
      rule: 'typescript:S1116',
      outcome: 'sent back',
      note: 'keep the comment',
      repo: 'owner/name',
    });

    const notes = await createLessons(path).recall('typescript:S1116', 'owner/name');
    assert.deepEqual(notes, ['sent back: keep the comment']);
  });
});
