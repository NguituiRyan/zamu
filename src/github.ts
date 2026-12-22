import type { Exec } from './exec.ts';

export type PullRequestState = 'OPEN' | 'MERGED' | 'CLOSED';

export interface PullRequest {
  number: number;
  url: string;
  state: PullRequestState;
}

export interface PullRequestInput {
  branch: string;
  title: string;
  body: string;
}

export interface GitHubOptions {
  exec: Exec;
  /** The repository as owner/name, as the gh command line expects it. */
  repo: string;
  nightBranch: string;
  /** Replaces secrets in every title, body and comment before gh is run. */
  hide?: (text: string) => string;
}

export interface GitHub {
  ensurePullRequest(input: PullRequestInput): Promise<PullRequest>;
  merge(number: number, sha: string): Promise<void>;
  comment(number: number, body: string): Promise<void>;
  label(number: number, name: string): Promise<void>;
  /** The pull request for a branch that is open or merged, if there is one. */
  find(branch: string): Promise<PullRequest | undefined>;
  /** The one morning pull request from the night branch into the default branch; undefined when the night branch is not ahead. */
  morning(input: { title: string; body: string; refresh?: boolean }): Promise<PullRequest | undefined>;
}

interface RawPullRequest {
  number: number;
  url: string;
  state: PullRequestState;
}

interface PullRequestView extends RawPullRequest {
  baseRefName: string;
}

const REUSABLE: PullRequestState[] = ['OPEN', 'MERGED'];

function numberFromUrl(url: string): number {
  const number = Number(url.split('/').pop());
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`could not read the pull request number from ${url}`);
  }
  return number;
}

export function createGitHub(options: GitHubOptions): GitHub {
  const { exec, repo, nightBranch } = options;
  const hide = options.hide ?? ((text: string) => text);

  async function gh(args: string[]): Promise<string> {
    const result = await exec(['gh', ...args], { cwd: process.cwd() });
    if (result.code !== 0) {
      const detail = result.stderr.trim() || `exit ${result.code}`;
      throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${detail}`);
    }
    return result.stdout;
  }

  async function view(number: number): Promise<PullRequestView> {
    const json = await gh([
      'pr',
      'view',
      String(number),
      '--repo',
      repo,
      '--json',
      'number,url,state,baseRefName',
    ]);
    return JSON.parse(json) as PullRequestView;
  }

  async function createPullRequest({ branch, title, body }: PullRequestInput, base = nightBranch): Promise<PullRequest> {
    const out = await gh([
      'pr',
      'create',
      '--repo',
      repo,
      '--base',
      base,
      '--head',
      branch,
      '--title',
      hide(title),
      '--body',
      hide(body),
    ]);
    const url = out.trim().split('\n').pop() ?? '';
    return { number: numberFromUrl(url), url, state: 'OPEN' };
  }

  async function ensurePullRequest(input: PullRequestInput): Promise<PullRequest> {
    const listed = JSON.parse(
      await gh([
        'pr',
        'list',
        '--repo',
        repo,
        '--head',
        input.branch,
        '--state',
        'all',
        '--limit',
        '100',
        '--json',
        'number,url,state',
      ]),
    ) as RawPullRequest[];
    const existing = listed.find((pr) => REUSABLE.includes(pr.state));
    if (existing) return { number: existing.number, url: existing.url, state: existing.state };
    return createPullRequest(input);
  }

  let defaultBranch: string | undefined;
  // The default branch as GitHub names it; one answer is kept for the rest of the run.
  async function defaultBranchName(): Promise<string> {
    if (defaultBranch === undefined) {
      const view = JSON.parse(await gh(['repo', 'view', repo, '--json', 'defaultBranchRef'])) as {
        defaultBranchRef?: { name?: string } | null;
      };
      const name = view.defaultBranchRef?.name;
      if (!name) throw new Error(`GitHub names no default branch for ${repo}`);
      defaultBranch = name;
    }
    return defaultBranch;
  }

  async function merge(number: number, sha: string): Promise<void> {
    const pr = await view(number);
    if (pr.state === 'MERGED') return;
    if (pr.baseRefName !== nightBranch) {
      throw new Error(
        `refusing to merge #${number}: its base is ${pr.baseRefName}, not ${nightBranch}`,
      );
    }
    if (pr.state !== 'OPEN') throw new Error(`refusing to merge #${number}: it is ${pr.state}`);
    if ((await defaultBranchName()) === nightBranch) {
      throw new Error(`refusing to merge #${number}: ${nightBranch} is the default branch`);
    }
    await gh([
      'pr',
      'merge',
      String(number),
      '--repo',
      repo,
      '--squash',
      '--delete-branch',
      '--match-head-commit',
      sha,
    ]);
  }

  async function comment(number: number, body: string): Promise<void> {
    await gh(['pr', 'comment', String(number), '--repo', repo, '--body', hide(body)]);
  }

  async function label(number: number, name: string): Promise<void> {
    const existing = JSON.parse(
      await gh(['label', 'list', '--repo', repo, '--limit', '500', '--json', 'name']),
    ) as { name: string }[];
    if (!existing.some((item) => item.name === name)) {
      await gh(['label', 'create', name, '--repo', repo]);
    }
    await gh(['pr', 'edit', String(number), '--repo', repo, '--add-label', name]);
  }

  async function find(branch: string): Promise<PullRequest | undefined> {
    const listed = JSON.parse(
      await gh([
        'pr',
        'list',
        '--repo',
        repo,
        '--head',
        branch,
        '--state',
        'all',
        '--limit',
        '100',
        '--json',
        'number,url,state',
      ]),
    ) as RawPullRequest[];
    const existing = listed.find((pr) => REUSABLE.includes(pr.state));
    return existing ? { number: existing.number, url: existing.url, state: existing.state } : undefined;
  }

  // The morning pull request is reused while open. Zamu never merges it: a person does, so merge refuses it.
  // With refresh false (no ticket landed tonight) an open morning pull request keeps its title and body.
  async function morning({ title, body, refresh = true }: { title: string; body: string; refresh?: boolean }): Promise<PullRequest | undefined> {
    const view = JSON.parse(await gh(['repo', 'view', repo, '--json', 'defaultBranchRef'])) as {
      defaultBranchRef: { name: string };
    };
    const base = view.defaultBranchRef.name;
    const ahead = Number((await gh(['api', `repos/${repo}/compare/${base}...${nightBranch}`, '--jq', '.ahead_by'])).trim());
    if (!(ahead > 0)) return undefined;
    const open = JSON.parse(
      await gh(['pr', 'list', '--repo', repo, '--head', nightBranch, '--base', base, '--state', 'open', '--limit', '100', '--json', 'number,url,state']),
    ) as RawPullRequest[];
    const existing = open[0];
    if (existing !== undefined) {
      if (!refresh) return { number: existing.number, url: existing.url, state: existing.state };
      await gh(['pr', 'edit', String(existing.number), '--repo', repo, '--title', hide(title), '--body', hide(body)]);
      return { number: existing.number, url: existing.url, state: existing.state };
    }
    return createPullRequest({ branch: nightBranch, title, body }, base);
  }

  return { ensurePullRequest, find, merge, comment, label, morning };
}
