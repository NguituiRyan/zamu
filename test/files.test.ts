import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendLine, readJsonIfExists, writeFileAtomic } from '../src/files.ts';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zamu-files-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('writeFileAtomic creates parent folders and writes the text', async () => {
  await withTempDir(async (dir) => {
    const target = join(dir, 'a', 'b', 'out.txt');
    await writeFileAtomic(target, 'hello');
    assert.equal(await readFile(target, 'utf8'), 'hello');
  });
});

test('writeFileAtomic replaces an existing file and leaves no temp files', async () => {
  await withTempDir(async (dir) => {
    const target = join(dir, 'out.txt');
    await writeFileAtomic(target, 'first');
    await writeFileAtomic(target, 'second');
    assert.equal(await readFile(target, 'utf8'), 'second');
    assert.deepEqual(await readdir(dir), ['out.txt']);
  });
});

test('readJsonIfExists returns undefined for a missing file', async () => {
  await withTempDir(async (dir) => {
    assert.equal(await readJsonIfExists(join(dir, 'missing.json')), undefined);
  });
});

test('readJsonIfExists parses an existing JSON file', async () => {
  await withTempDir(async (dir) => {
    const target = join(dir, 'data.json');
    await writeFileAtomic(target, JSON.stringify({ n: 1 }));
    assert.deepEqual(await readJsonIfExists(target), { n: 1 });
  });
});

test('appendLine creates the file and folders, then appends one line each call', async () => {
  await withTempDir(async (dir) => {
    const target = join(dir, 'logs', 'night.log');
    await appendLine(target, 'first');
    await appendLine(target, 'second');
    assert.equal(await readFile(target, 'utf8'), 'first\nsecond\n');
  });
});
