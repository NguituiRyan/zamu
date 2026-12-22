import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendLine, readJsonIfExists, renameWithRetry, writeFileAtomic } from '../src/files.ts';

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

function lockedError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: file in use`), { code });
}

test('renameWithRetry retries a file Windows holds open, pausing a little longer each time', async () => {
  const pauses: number[] = [];
  let calls = 0;
  await renameWithRetry('a', 'b', {
    rename: async () => {
      calls += 1;
      if (calls < 3) throw lockedError('EPERM');
    },
    pause: async (ms) => {
      pauses.push(ms);
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(pauses, [20, 40]);
});

test('renameWithRetry retries EBUSY too', async () => {
  let calls = 0;
  await renameWithRetry('a', 'b', {
    rename: async () => {
      calls += 1;
      if (calls === 1) throw lockedError('EBUSY');
    },
    pause: async () => {},
  });
  assert.equal(calls, 2);
});

test('renameWithRetry gives up after five attempts and throws the last error', async () => {
  let calls = 0;
  const pauses: number[] = [];
  await assert.rejects(
    renameWithRetry('a', 'b', {
      rename: async () => {
        calls += 1;
        throw lockedError('EPERM');
      },
      pause: async (ms) => {
        pauses.push(ms);
      },
    }),
    { code: 'EPERM' },
  );
  assert.equal(calls, 5);
  assert.equal(pauses.length, 4);
});

test('renameWithRetry does not retry an error that is not about a held file', async () => {
  let calls = 0;
  await assert.rejects(
    renameWithRetry('a', 'b', {
      rename: async () => {
        calls += 1;
        throw lockedError('ENOENT');
      },
      pause: async () => {
        throw new Error('should not pause');
      },
    }),
    { code: 'ENOENT' },
  );
  assert.equal(calls, 1);
});

test('renameWithRetry uses the real rename by default', async () => {
  await withTempDir(async (dir) => {
    const from = join(dir, 'from.txt');
    const to = join(dir, 'to.txt');
    await writeFile(from, 'moved', 'utf8');
    await renameWithRetry(from, to);
    assert.equal(await readFile(to, 'utf8'), 'moved');
  });
});

test('readJsonIfExists rethrows errors other than a missing file', async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(readJsonIfExists(dir), (error: unknown) => (error as NodeJS.ErrnoException).code !== 'ENOENT');
  });
});
