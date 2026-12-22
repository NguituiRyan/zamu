import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Exec, ExecResult } from '../src/exec.ts';
import { createGitHub } from '../src/github.ts';

type Answer = (args: string[]) => Partial<ExecResult> | undefined;

function fakeExec(answer: Answer = () => undefined): { exec: Exec; calls: string[][] } {
  const calls: string[][] = [];
  const exec: Exec = async (command) => {
    calls.push(command);
    // The real gh refuses --repo on repo view: there the repository is a plain argument.
    if (command[1] === 'repo' && command[2] === 'view' && command.includes('--repo')) {
      return { code: 1, stdout: '', stderr: 'unknown flag: --repo', timedOut: false };
    }
    const reply = answer(command.slice(1)) ?? {};
    return { code: 0, stdout: '', stderr: '', timedOut: false, ...reply };
  };
  return { exec, calls };
}

const REPO = 'owner/name';
const PR_URL = 'https://github.com/owner/name/pull/9';

function github(answer?: Answer): { gh: ReturnType<typeof createGitHub>; calls: string[][] } {
  const fake = fakeExec(answer);
  const gh = createGitHub({ exec: fake.exec, repo: REPO, nightBranch: 'night-shift' });
  return { gh, calls: fake.calls };
}

function callsOf(calls: string[][], command: string[]): string[][] {
  return calls.filter((call) => call[1] === command[0] && call[2] === command[1]);
}

test('ensurePullRequest returns the open pull request for the branch without creating one', async () => {
  const { gh, calls } = github((args) => {
    if (args[0] === 'pr' && args[1] === 'list') {
      return {
        stdout: JSON.stringify([
          { number: 4, url: 'https://github.com/owner/name/pull/4', state: 'CLOSED' },
          { number: 7, url: 'https://github.com/owner/name/pull/7', state: 'OPEN' },
        ]),
      };
    }
    return undefined;
  });
  const pr = await gh.ensurePullRequest({ branch: 'ticket-1', title: 't', body: 'b' });
  assert.deepEqual(pr, { number: 7, url: 'https://github.com/owner/name/pull/7', state: 'OPEN' });
  assert.equal(callsOf(calls, ['pr', 'create']).length, 0);
  assert.ok(calls[0]?.includes('ticket-1'));
});

test('ensurePullRequest returns a merged pull request for the branch', async () => {
  const { gh, calls } = github((args) =>
    args[1] === 'list'
      ? { stdout: JSON.stringify([{ number: 3, url: 'https://github.com/owner/name/pull/3', state: 'MERGED' }]) }
      : undefined,
  );
  const pr = await gh.ensurePullRequest({ branch: 'ticket-1', title: 't', body: 'b' });
  assert.equal(pr.state, 'MERGED');
  assert.equal(pr.number, 3);
  assert.equal(callsOf(calls, ['pr', 'create']).length, 0);
});

test('ensurePullRequest creates a pull request into the night branch when none exists', async () => {
  const { gh, calls } = github((args) => {
    if (args[1] === 'list') return { stdout: '[]' };
    if (args[1] === 'create') return { stdout: `warning line\n${PR_URL}\n` };
    return undefined;
  });
  const pr = await gh.ensurePullRequest({ branch: 'ticket-1', title: 'Fix', body: 'Body' });
  assert.deepEqual(pr, { number: 9, url: PR_URL, state: 'OPEN' });
  const [create] = callsOf(calls, ['pr', 'create']);
  assert.ok(create);
  const base = create.indexOf('--base');
  const head = create.indexOf('--head');
  assert.equal(create[base + 1], 'night-shift');
  assert.equal(create[head + 1], 'ticket-1');
});

test('merge squash-merges with the head commit guard and deletes the branch', async () => {
  const { gh, calls } = github((args) => {
    if (args[0] === 'repo' && args[1] === 'view') {
      return { stdout: JSON.stringify({ defaultBranchRef: { name: 'main' } }) };
    }
    return args[1] === 'view'
      ? { stdout: JSON.stringify({ number: 9, url: PR_URL, state: 'OPEN', baseRefName: 'night-shift' }) }
      : undefined;
  });
  await gh.merge(9, 'abc123');
  const [merge] = callsOf(calls, ['pr', 'merge']);
  assert.deepEqual(merge, [
    'gh',
    'pr',
    'merge',
    '9',
    '--repo',
    REPO,
    '--squash',
    '--delete-branch',
    '--match-head-commit',
    'abc123',
  ]);
});

test('merge returns without error and without merging when the pull request is already merged', async () => {
  const { gh, calls } = github((args) =>
    args[1] === 'view'
      ? { stdout: JSON.stringify({ number: 9, url: PR_URL, state: 'MERGED', baseRefName: 'night-shift' }) }
      : undefined,
  );
  await gh.merge(9, 'abc123');
  assert.equal(callsOf(calls, ['pr', 'merge']).length, 0);
});

test('merge refuses a pull request whose base is not the night branch', async () => {
  const { gh, calls } = github((args) =>
    args[1] === 'view'
      ? { stdout: JSON.stringify({ number: 9, url: PR_URL, state: 'OPEN', baseRefName: 'main' }) }
      : undefined,
  );
  await assert.rejects(gh.merge(9, 'abc123'), /not night-shift/);
  assert.equal(callsOf(calls, ['pr', 'merge']).length, 0);
});

test('comment posts the body on the pull request', async () => {
  const { gh, calls } = github();
  await gh.comment(9, 'hello');
  assert.deepEqual(calls[0]?.slice(1), ['pr', 'comment', '9', '--repo', REPO, '--body', 'hello']);
});

test('label creates the label when it is missing and then adds it', async () => {
  const { gh, calls } = github((args) => (args[1] === 'list' ? { stdout: '[{"name":"bug"}]' } : undefined));
  await gh.label(9, 'zamu');
  assert.equal(callsOf(calls, ['label', 'create']).length, 1);
  assert.equal(callsOf(calls, ['pr', 'edit']).length, 1);
});

test('label does not create a label that already exists', async () => {
  const { gh, calls } = github((args) => (args[1] === 'list' ? { stdout: '[{"name":"zamu"}]' } : undefined));
  await gh.label(9, 'zamu');
  assert.equal(callsOf(calls, ['label', 'create']).length, 0);
  assert.equal(callsOf(calls, ['pr', 'edit']).length, 1);
});

test('morning reads the default branch with gh repo view and the repository as an argument', async () => {
  const { gh, calls } = github((args) => {
    if (args[0] === 'repo') return { stdout: JSON.stringify({ defaultBranchRef: { name: 'main' } }) };
    if (args[0] === 'api') return { stdout: '2\n' };
    if (args[0] === 'pr' && args[1] === 'list') return { stdout: '[]' };
    if (args[0] === 'pr' && args[1] === 'create') return { stdout: `${PR_URL}\n` };
    return undefined;
  });
  const pr = await gh.morning({ title: 't', body: 'b' });
  assert.equal(pr?.number, 9);
  assert.deepEqual(calls[0]?.slice(1, 5), ['repo', 'view', REPO, '--json']);
});

test('morning leaves an open pull request as it is when no ticket landed tonight', async () => {
  const { gh, calls } = github((args) => {
    if (args[0] === 'repo') return { stdout: JSON.stringify({ defaultBranchRef: { name: 'main' } }) };
    if (args[0] === 'api') return { stdout: '2\n' };
    if (args[0] === 'pr' && args[1] === 'list') return { stdout: JSON.stringify([{ number: 5, url: 'https://github.com/owner/name/pull/5', state: 'OPEN' }]) };
    return undefined;
  });
  const pr = await gh.morning({ title: 'Tonight', body: 'Landed: none', refresh: false });
  assert.equal(pr?.number, 5);
  assert.equal(pr?.url, 'https://github.com/owner/name/pull/5');
  assert.equal(callsOf(calls, ['pr', 'edit']).length, 0);
  assert.equal(callsOf(calls, ['pr', 'create']).length, 0);
});

test('a failing gh command throws with its error text', async () => {
  const { gh } = github(() => ({ code: 1, stderr: 'HTTP 500: boom\n' }));
  await assert.rejects(gh.comment(9, 'hi'), /HTTP 500: boom/);
});

test('secrets never reach gh', async () => {
  const secret = 'sonar-456';
  const hide = (text: string) => text.split(secret).join('[hidden]');
  const none = fakeExec((args) => {
    if (args[0] === 'repo') return { stdout: JSON.stringify({ defaultBranchRef: { name: 'main' } }) };
    if (args[0] === 'api') return { stdout: '1\n' };
    if (args[0] === 'pr' && args[1] === 'list') return { stdout: '[]' };
    if (args[0] === 'pr' && args[1] === 'create') return { stdout: `${PR_URL}\n` };
    return undefined;
  });
  const noneGh = createGitHub({ exec: none.exec, repo: REPO, nightBranch: 'night-shift', hide });
  await noneGh.ensurePullRequest({ branch: 'ticket-1', title: `Fix ${secret}`, body: `Body ${secret}` });
  await noneGh.comment(9, `note ${secret}`);
  await noneGh.morning({ title: `Morning ${secret}`, body: `Report ${secret}` });
  assert.equal(callsOf(none.calls, ['pr', 'create']).length, 2);
  for (const create of callsOf(none.calls, ['pr', 'create'])) {
    assert.equal((create[create.indexOf('--title') + 1] ?? '').includes('[hidden]'), true);
    assert.equal((create[create.indexOf('--body') + 1] ?? '').includes('[hidden]'), true);
  }
  for (const arg of none.calls.flat()) assert.equal(arg.includes(secret), false, arg);

  const open = fakeExec((args) => {
    if (args[0] === 'repo') return { stdout: JSON.stringify({ defaultBranchRef: { name: 'main' } }) };
    if (args[0] === 'api') return { stdout: '1\n' };
    if (args[0] === 'pr' && args[1] === 'list') {
      return { stdout: JSON.stringify([{ number: 9, url: PR_URL, state: 'OPEN' }]) };
    }
    return undefined;
  });
  const openGh = createGitHub({ exec: open.exec, repo: REPO, nightBranch: 'night-shift', hide });
  await openGh.morning({ title: `Morning ${secret}`, body: `Report ${secret}` });
  const [edit] = callsOf(open.calls, ['pr', 'edit']);
  assert.ok(edit);
  assert.equal(edit[edit.indexOf('--title') + 1], 'Morning [hidden]');
  assert.equal(edit[edit.indexOf('--body') + 1], 'Report [hidden]');
  for (const arg of open.calls.flat()) assert.equal(arg.includes(secret), false, arg);
});
