import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FixInput, Fundi, FundiResult } from '../src/tirion.ts';
import { meterFundi, type Meter } from '../src/shift-run.ts';

// A Tirion that reports each session's total cost, as the real one does, one result after another.
function fundiReporting(results: Array<{ session: string; costUsd: number }>): Fundi {
  const queue = [...results];
  return {
    async fix(): Promise<FundiResult> {
      const next = queue.shift();
      assert.ok(next, 'a result is queued');
      return { status: 'done', session: next.session, omegaSession: 'o', costUsd: next.costUsd, summary: 'fixed' };
    },
  } as unknown as Fundi;
}

test('a resumed session is booked only for the part above what is already booked', async () => {
  const meter: Meter = { fundiUsd: 0, sessions: {} };
  const fundi = meterFundi(
    fundiReporting([
      { session: 's1', costUsd: 0.25 },
      { session: 's1', costUsd: 0.4 },
      { session: 's2', costUsd: 0.1 },
    ]),
    meter,
  );
  await fundi.fix({} as FixInput);
  await fundi.fix({} as FixInput);
  await fundi.fix({} as FixInput);
  assert.equal(Math.round(meter.fundiUsd * 1000) / 1000, 0.5, 's1 books 0.40 once, then s2 adds 0.10');
});
