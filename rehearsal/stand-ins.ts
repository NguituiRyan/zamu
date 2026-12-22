import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { run as runProcess, type ExecResult } from '../src/exec.ts';

export const ROOT_ENV = 'ZAMU_REHEARSAL_DIR';

export const STAND_IN_NOTICE =
  'Stand-ins in this rehearsal: Tirion (rehearsal/fake-tirion.mjs), SonarQube and GitHub (rehearsal/stand-ins.ts) ' +
  'and the model (rehearsal/model.ts). Everything else is the real program: the shift, the ledger, checkpoints, ' +
  'the log, the report and git on a local bare repository.';

/** Where the rehearsal keeps its folders. Nothing is fetched from the repo name; it only has to look like one. */
export interface Paths {
  root: string;
  bare: string;
  repo: string;
  projectKey: string;
}

export interface RawIssue {
  key: string;
  rule: string;
  file: string;
  line: number;
  message: string;
}

export type BareGit = (args: string[]) => Promise<ExecResult>;

const IDENTITY: Record<string, string> = {
  GIT_AUTHOR_NAME: 'GitHub stand-in',
  GIT_AUTHOR_EMAIL: 'stand-in@example.test',
  GIT_COMMITTER_NAME: 'GitHub stand-in',
  GIT_COMMITTER_EMAIL: 'stand-in@example.test',
};

export function pathsFor(root: string): Paths {
  const repo = 'rehearsal/zamu-target';
  return {
    root,
    bare: join(root, 'remote', 'zamu-target.git'),
    repo,
    projectKey: 'rehearsal_zamu-target',
  };
}

export function bareGit(paths: Paths): BareGit {
  return (args) => runProcess(['git', '--git-dir', paths.bare, ...args], { cwd: paths.root, env: { ...process.env, ...IDENTITY } });
}

/** Every stand-in call goes to calls.jsonl, so the plug test can count pull requests and merges. */
export async function record(root: string, call: Record<string, unknown>): Promise<void> {
  const dir = join(root, 'stand-ins');
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, 'calls.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...call })}\n`);
}

function ok(stdout: string): ExecResult {
  return { code: 0, stdout, stderr: '', timedOut: false };
}

function fail(stderr: string): ExecResult {
  return { code: 1, stdout: '', stderr, timedOut: false };
}

function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

// ---- GitHub: pull requests and labels in a JSON file, answering the gh command line ----

interface PullRequest {
  number: number;
  url: string;
  state: 'OPEN' | 'MERGED';
  head: string;
  base: string;
  title: string;
  labels: string[];
}

interface GitHubState {
  prs: PullRequest[];
  labels: string[];
  comments: { number: number; body: string }[];
}

function statePath(root: string): string {
  return join(root, 'stand-ins', 'github.json');
}

async function loadGitHub(root: string): Promise<GitHubState> {
  try {
    return JSON.parse(await readFile(statePath(root), 'utf8')) as GitHubState;
  } catch {
    return { prs: [], labels: [], comments: [] };
  }
}

async function saveGitHub(root: string, state: GitHubState): Promise<void> {
  await mkdir(join(root, 'stand-ins'), { recursive: true });
  await writeFile(statePath(root), `${JSON.stringify(state, null, 2)}\n`);
}

async function tip(git: BareGit, branch: string): Promise<string | undefined> {
  const result = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  return result.code === 0 ? result.stdout.trim() : undefined;
}

function findPr(state: GitHubState, number: number): PullRequest | undefined {
  return state.prs.find((pr) => pr.number === number);
}

function createPr(paths: Paths, state: GitHubState, args: string[]): ExecResult {
  const branch = flag(args, '--head');
  const base = flag(args, '--base');
  if (!branch || !base) return fail('pr create needs --head and --base');
  const number = state.prs.length + 1;
  const url = `https://github.com/${paths.repo}/pull/${number}`;
  state.prs.push({ number, url, state: 'OPEN', head: branch, base, title: flag(args, '--title') ?? '', labels: [] });
  return ok(`${url}\n`);
}

async function mergePr(paths: Paths, git: BareGit, state: GitHubState, args: string[]): Promise<ExecResult> {
  const pr = findPr(state, Number(args[2]));
  if (!pr) return fail(`no pull request ${args[2]}`);
  if (pr.state === 'MERGED') return ok('');
  const expected = flag(args, '--match-head-commit');
  const head = await tip(git, pr.head);
  if (head === undefined || head !== expected) return fail(`the head of ${pr.head} is ${head ?? 'missing'}, not ${expected}`);
  const base = await tip(git, pr.base);
  if (base === undefined) return fail(`branch ${pr.base} is missing`);
  const merged = await git(['merge-tree', '--write-tree', base, head]);
  if (merged.code !== 0) return fail(`the merge of ${pr.head} into ${pr.base} conflicts`);
  const tree = merged.stdout.split('\n')[0]?.trim() ?? '';
  const commit = await git(['commit-tree', tree, '-p', base, '-m', pr.title]);
  if (commit.code !== 0) return fail(commit.stderr);
  const sha = commit.stdout.trim();
  await git(['update-ref', `refs/heads/${pr.base}`, sha, base]);
  await git(['update-ref', '-d', `refs/heads/${pr.head}`]);
  pr.state = 'MERGED';
  return ok(`Merged ${pr.url}\n`);
}

async function handleGh(paths: Paths, git: BareGit, state: GitHubState, args: string[]): Promise<ExecResult> {
  switch (`${args[0]} ${args[1]}`) {
    case 'repo view':
      return ok(JSON.stringify({ defaultBranchRef: { name: 'main' } }));
    case 'pr list': {
      const head = flag(args, '--head');
      const found = state.prs.filter((pr) => pr.head === head).map((pr) => ({ number: pr.number, url: pr.url, state: pr.state }));
      return ok(JSON.stringify(found));
    }
    case 'pr view': {
      const pr = findPr(state, Number(args[2]));
      if (!pr) return fail(`no pull request ${args[2]}`);
      return ok(JSON.stringify({ number: pr.number, url: pr.url, state: pr.state, baseRefName: pr.base }));
    }
    case 'pr create':
      return createPr(paths, state, args);
    case 'pr merge':
      return mergePr(paths, git, state, args);
    case 'pr comment': {
      const pr = findPr(state, Number(args[2]));
      if (!pr) return fail(`no pull request ${args[2]}`);
      state.comments.push({ number: pr.number, body: flag(args, '--body') ?? '' });
      return ok('');
    }
    case 'pr edit': {
      const pr = findPr(state, Number(args[2]));
      if (!pr) return fail(`no pull request ${args[2]}`);
      const label = flag(args, '--add-label');
      if (label && !pr.labels.includes(label)) pr.labels.push(label);
      return ok('');
    }
    case 'label list':
      return ok(JSON.stringify(state.labels.map((name) => ({ name }))));
    case 'label create': {
      const name = args[2] ?? '';
      if (!state.labels.includes(name)) state.labels.push(name);
      return ok('');
    }
    default:
      return fail(`the stand-in GitHub does not handle: gh ${args.join(' ')}`);
  }
}

/** Answers the gh command line zamu runs. The pull requests live in stand-ins/github.json. */
export function gitHubStandIn(paths: Paths, git: BareGit): (args: string[]) => Promise<ExecResult> {
  return async (args) => {
    const number = Number(args[2]);
    const state = await loadGitHub(paths.root);
    const pr = findPr(state, number);
    const wasOpen = pr?.state === 'OPEN';
    const result = await handleGh(paths, git, state, args);
    await saveGitHub(paths.root, state);
    await record(paths.root, {
      service: 'github',
      op: `${args[0]} ${args[1]}`,
      branch: flag(args, '--head') ?? pr?.head,
      number: Number.isInteger(number) ? number : undefined,
      code: result.code,
      merged: args[1] === 'merge' && wasOpen && result.code === 0,
    });
    return result;
  };
}

// ---- SonarQube: the web API zamu reads, answered from the issues file and the bare repo ----

interface Answer {
  status: number;
  body: unknown;
}

function issueJson(paths: Paths, issue: RawIssue): Record<string, unknown> {
  return {
    key: issue.key,
    rule: issue.rule,
    component: `${paths.projectKey}:${issue.file}`,
    line: issue.line,
    message: issue.message,
    severity: 'MINOR',
    type: 'CODE_SMELL',
    effort: '5min',
  };
}

async function pullRequestsBody(paths: Paths, git: BareGit): Promise<unknown[]> {
  const state = await loadGitHub(paths.root);
  const analyses: unknown[] = [];
  for (const pr of state.prs) {
    const sha = await tip(git, pr.head);
    if (sha === undefined) continue;
    analyses.push({ key: String(pr.number), commit: { sha }, analysisDate: new Date().toISOString(), status: { qualityGateStatus: 'OK' } });
  }
  return analyses;
}

async function route(paths: Paths, git: BareGit, issues: RawIssue[], url: URL): Promise<Answer> {
  switch (url.pathname) {
    case '/api/issues/search': {
      const list = url.searchParams.has('pullRequest') ? [] : issues;
      return { status: 200, body: { issues: list.map((issue) => issueJson(paths, issue)), paging: { total: list.length } } };
    }
    case '/api/project_pull_requests/list':
      return { status: 200, body: { pullRequests: await pullRequestsBody(paths, git) } };
    case '/api/qualitygates/project_status':
      return { status: 200, body: { projectStatus: { status: 'OK', conditions: [] } } };
    case '/api/measures/component':
      return {
        status: 200,
        body: {
          component: {
            measures: [
              { metric: 'violations', value: String(issues.length) },
              { metric: 'sqale_index', value: String(issues.length * 5) },
              { metric: 'ncloc', value: '100' },
            ],
          },
        },
      };
    default:
      return { status: 404, body: { errors: [{ msg: `the stand-in SonarQube has no ${url.pathname}` }] } };
  }
}

/** A fetch that answers the SonarQube endpoints zamu calls. */
export function sonarStandIn(paths: Paths, git: BareGit, issues: RawIssue[]): (input: string | URL | Request) => Promise<Response> {
  return async (input) => {
    const url = new URL(String(input));
    await record(paths.root, { service: 'sonar', op: url.pathname });
    const answer = await route(paths, git, issues, url);
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    });
  };
}
