// Stand-in for Tirion: the same flags as the real one, a few seconds of work, a canned edit for the
// ticket's file, and a result file of the real shape. Nothing here calls a model.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const WORK_MS = 4000;

// The whole new text of each file the rehearsal's tickets change.
const FIXES = {
  'src/clamp.ts': [
    'export function clamp(value: number, low: number, high: number): number {',
    '  if (value < low) return low;',
    '  if (value > high) return high;',
    '  return value;',
    '}',
    '',
  ],
  'src/format.ts': [
    "const LABELS: Record<string, string> = { error: 'ERR', warn: 'WARN' };",
    '',
    'export function label(kind: string): string {',
    "  return LABELS[kind] ?? 'INFO';",
    '}',
    '',
    'export function padLeft(text: string, width: number): string {',
    '  return text.padStart(width);',
    '}',
    '',
  ],
  'src/slug.ts': [
    "const DASH = '-';",
    '',
    'export function slug(text: string): string {',
    '  return text.toLowerCase().replace(/[^a-z0-9]+/g, DASH);',
    '}',
    '',
    'export function joinSlugs(parts: string[]): string {',
    '  return parts.map(slug).join(DASH);',
    '}',
    '',
    'export function trimDashes(text: string): string {',
    "  return text.replace(/^-+|-+$/g, '');",
    '}',
    '',
  ],
};

function flag(name) {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// The Fundi writes the task to stdin. Read it, but never wait long for a stream that stays open.
async function readTask() {
  const chunks = [];
  const reading = (async () => {
    for await (const chunk of process.stdin) chunks.push(chunk);
  })();
  await Promise.race([reading, sleep(2000)]);
  return Buffer.concat(chunks).toString('utf8');
}

const task = await readTask();
const file = /issues in (\S+)\.\r?\n/.exec(task)?.[1] ?? '';
// The plug test waits for this marker: it shows the fix step is in progress and has not saved yet.
const resultFile = flag('--result-file');
await mkdir(dirname(resultFile), { recursive: true });
await writeFile(`${resultFile}.started`, '');
await sleep(WORK_MS);
if (FIXES[file]) await writeFile(join(process.cwd(), file), FIXES[file].join('\n'));
await writeFile(
  flag('--result-file'),
  `${JSON.stringify(
    {
      outcome: { status: 'completed' },
      final_text: `Rehearsal stand-in changed ${file || 'nothing'}.`,
      usage: { session: { estimated_usd_micros: 0 } },
    },
    null,
    2,
  )}\n`,
);
