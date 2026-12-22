import { stripTrailing } from './text.ts';

export interface SonarResponse {
  status: number;
  json(): Promise<unknown>;
}

export interface SonarRequestInit {
  headers: Record<string, string>;
  signal?: AbortSignal;
}

export type SonarFetch = (url: string, init: SonarRequestInit) => Promise<SonarResponse>;

export type SonarSleep = (ms: number) => Promise<void>;

export interface SonarOptions {
  host: string;
  token: string;
  organization?: string;
  projectKey: string;
  fetch: SonarFetch;
  sleep: SonarSleep;
}

export interface SonarIssue {
  key: string;
  rule: string;
  file: string;
  line: number | undefined;
  message: string;
  severity: string;
  type: string;
  debtMinutes: number;
}

export interface QualityCondition {
  metric: string;
  status: string;
  actual: string | undefined;
  threshold: string | undefined;
}

export interface PullRequestAnalysis {
  sha: string;
  analysedAt: string | undefined;
  gate: string | undefined;
}

export interface Totals {
  issues: number;
  debtMinutes: number;
  lines: number;
  coverage: number;
}

export interface UntestedOptions {
  // Says whether a source file may be tested (include, not exclude, not hands-off).
  match: (file: string) => boolean;
  minUncovered: number;
}

export interface UntestedFile {
  file: string;
  uncovered: number;
  toCover: number;
  // The uncovered line numbers, in file order.
  lines: number[];
}

export type GateOutcome =
  | { status: 'OK' | 'ERROR'; conditions: QualityCondition[]; issues: SonarIssue[]; url: string }
  | { status: 'TIMEOUT' };

export interface WaitForGateOptions {
  pr: string;
  sha: string;
  timeoutMs: number;
  pollMs: number;
  signal?: AbortSignal;
}

export interface Sonar {
  openIssues(): Promise<SonarIssue[]>;
  pullRequestAnalysis(prKey: string, signal?: AbortSignal): Promise<PullRequestAnalysis | undefined>;
  waitForGate(options: WaitForGateOptions): Promise<GateOutcome>;
  totals(): Promise<Totals>;
  untested(options: UntestedOptions): Promise<UntestedFile[]>;
}

const PAGE_SIZE = 500;
const BASE_RETRY_MS = 1_000;
const MAX_RETRY_MS = 60_000;
const RETRY_BUDGET_MS = 30 * 60_000;
const EFFORT = /^(?:(\d+)h)?(?:(\d+)min)?$/;

interface RawIssue {
  key: string;
  rule: string;
  component: string;
  line?: number;
  message: string;
  severity: string;
  type: string;
  effort?: string;
}

interface IssueSearch {
  issues: RawIssue[];
  paging: { total: number };
}

interface RawPullRequest {
  key: string;
  commit: { sha: string };
  analysisDate?: string;
  status?: { qualityGateStatus?: string };
}

interface PullRequestList {
  pullRequests: RawPullRequest[];
}

interface RawCondition {
  metricKey: string;
  status: string;
  actualValue?: string;
  errorThreshold?: string;
}

interface ProjectStatus {
  projectStatus: { status: string; conditions?: RawCondition[] };
}

interface Measures {
  component: { measures: { metric: string; value: string }[] };
}

interface RawComponent {
  key: string;
  measures?: { metric: string; value: string }[];
}

interface ComponentTree {
  paging: { total: number };
  components: RawComponent[];
}

interface SourceLines {
  sources: { line: number; lineHits?: number }[];
}

type Attempt = { retry: true } | { retry: false; body: unknown };

interface RetryState {
  attempt: number;
  waitedMs: number;
}

// Converts SonarQube effort text ("5min", "1h30min", "2h") to minutes. Missing or unreadable text is 0.
export function parseEffort(effort: string | undefined): number {
  const match = EFFORT.exec((effort ?? '').trim());
  if (!match) return 0;
  return Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error('SonarQube request was aborted');
}

function retryable(status: number): boolean {
  return status === 429 || status >= 500;
}

function retryDelay(attempt: number): number {
  return Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** attempt);
}

function measureValue(measures: Measures['component']['measures'], metric: string): number {
  return Number(measures.find((measure) => measure.metric === metric)?.value ?? 0);
}

function toCondition(condition: RawCondition): QualityCondition {
  return {
    metric: condition.metricKey,
    status: condition.status,
    actual: condition.actualValue,
    threshold: condition.errorThreshold,
  };
}

export function createSonar(options: SonarOptions): Sonar {
  const host = stripTrailing(options.host, '/');
  const prefix = `${options.projectKey}:`;
  const headers = { Authorization: `Bearer ${options.token}`, Accept: 'application/json' };

  async function attemptOnce(url: string, signal?: AbortSignal): Promise<Attempt> {
    let response: SonarResponse;
    try {
      response = await options.fetch(url, { headers, signal });
    } catch {
      throwIfAborted(signal);
      return { retry: true };
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `SonarQube refused the request (HTTP ${response.status}); check the SONAR token and its permissions`,
      );
    }
    if (retryable(response.status)) return { retry: true };
    if (response.status < 200 || response.status > 299) {
      throw new Error(`SonarQube answered HTTP ${response.status}`);
    }
    return { retry: false, body: await response.json() };
  }

  async function backoff(state: RetryState): Promise<void> {
    const delay = retryDelay(state.attempt);
    if (state.waitedMs + delay > RETRY_BUDGET_MS) {
      throw new Error('SonarQube stayed unreachable for 30 minutes; giving up');
    }
    state.attempt += 1;
    state.waitedMs += delay;
    await options.sleep(delay);
  }

  async function send(url: string, signal?: AbortSignal): Promise<unknown> {
    const state: RetryState = { attempt: 0, waitedMs: 0 };
    for (;;) {
      throwIfAborted(signal);
      const attempt = await attemptOnce(url, signal);
      if (!attempt.retry) return attempt.body;
      await backoff(state);
    }
  }

  function getJson(
    path: string,
    params: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const query: Record<string, string> = { ...params };
    if (options.organization) query.organization = options.organization;
    return send(`${host}${path}?${new URLSearchParams(query).toString()}`, signal);
  }

  function toIssue(raw: RawIssue): SonarIssue {
    return {
      key: raw.key,
      rule: raw.rule,
      file: raw.component.startsWith(prefix) ? raw.component.slice(prefix.length) : raw.component,
      line: raw.line,
      message: raw.message,
      severity: raw.severity,
      type: raw.type,
      debtMinutes: parseEffort(raw.effort),
    };
  }

  async function fetchIssues(
    params: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<SonarIssue[]> {
    const issues: SonarIssue[] = [];
    for (let page = 1; ; page += 1) {
      const body = (await getJson(
        '/api/issues/search',
        { ...params, resolved: 'false', ps: String(PAGE_SIZE), p: String(page) },
        signal,
      )) as IssueSearch;
      issues.push(...body.issues.map(toIssue));
      if (body.issues.length === 0 || issues.length >= body.paging.total) return issues;
    }
  }

  async function pullRequestAnalysis(
    prKey: string,
    signal?: AbortSignal,
  ): Promise<PullRequestAnalysis | undefined> {
    const body = (await getJson(
      '/api/project_pull_requests/list',
      { project: options.projectKey },
      signal,
    )) as PullRequestList;
    const match = body.pullRequests.find((pullRequest) => pullRequest.key === prKey);
    if (!match) return undefined;
    return {
      sha: match.commit.sha,
      analysedAt: match.analysisDate,
      gate: match.status?.qualityGateStatus,
    };
  }

  async function readGate(pr: string, signal?: AbortSignal): Promise<GateOutcome> {
    const body = (await getJson(
      '/api/qualitygates/project_status',
      { projectKey: options.projectKey, pullRequest: pr },
      signal,
    )) as ProjectStatus;
    const issues = await fetchIssues(
      { componentKeys: options.projectKey, pullRequest: pr },
      signal,
    );
    return {
      status: body.projectStatus.status === 'OK' ? 'OK' : 'ERROR',
      conditions: (body.projectStatus.conditions ?? []).map(toCondition),
      issues,
      url: `${host}/summary/new_code?id=${encodeURIComponent(options.projectKey)}&pullRequest=${encodeURIComponent(pr)}`,
    };
  }

  async function waitForGate(request: WaitForGateOptions): Promise<GateOutcome> {
    const { pr, sha, timeoutMs, pollMs, signal } = request;
    let waitedMs = 0;
    for (;;) {
      throwIfAborted(signal);
      const analysis = await pullRequestAnalysis(pr, signal);
      if (analysis?.sha === sha) return readGate(pr, signal);
      if (waitedMs >= timeoutMs) return { status: 'TIMEOUT' };
      const step = Math.min(pollMs, timeoutMs - waitedMs);
      await options.sleep(step);
      waitedMs += step;
    }
  }

  async function totals(): Promise<Totals> {
    const body = (await getJson('/api/measures/component', {
      component: options.projectKey,
      metricKeys: 'violations,sqale_index,ncloc,coverage',
    })) as Measures;
    const measures = body.component.measures;
    return {
      issues: measureValue(measures, 'violations'),
      debtMinutes: measureValue(measures, 'sqale_index'),
      lines: measureValue(measures, 'ncloc'),
      coverage: measureValue(measures, 'coverage'),
    };
  }

  async function fetchComponents(): Promise<RawComponent[]> {
    const components: RawComponent[] = [];
    for (let page = 1; ; page += 1) {
      const body = (await getJson('/api/measures/component_tree', {
        component: options.projectKey,
        metricKeys: 'uncovered_lines,lines_to_cover,lines',
        qualifiers: 'FIL',
        ps: String(PAGE_SIZE),
        p: String(page),
      })) as ComponentTree;
      components.push(...body.components);
      if (body.components.length === 0 || components.length >= body.paging.total) return components;
    }
  }

  async function uncoveredLines(key: string, lines: number): Promise<number[]> {
    const body = (await getJson('/api/sources/lines', {
      key,
      from: '1',
      to: String(lines),
    })) as SourceLines;
    return body.sources.filter((source) => source.lineHits === 0).map((source) => source.line);
  }

  async function untested(request: UntestedOptions): Promise<UntestedFile[]> {
    const found: UntestedFile[] = [];
    for (const component of await fetchComponents()) {
      const file = component.key.startsWith(prefix) ? component.key.slice(prefix.length) : component.key;
      if (!request.match(file)) continue;
      const measures = component.measures ?? [];
      const uncovered = measureValue(measures, 'uncovered_lines');
      const lines = measureValue(measures, 'lines');
      if (uncovered < request.minUncovered || lines === 0) continue;
      found.push({
        file,
        uncovered,
        toCover: measureValue(measures, 'lines_to_cover'),
        lines: await uncoveredLines(component.key, lines),
      });
    }
    return found;
  }

  return {
    openIssues: () => fetchIssues({ componentKeys: options.projectKey }),
    pullRequestAnalysis,
    waitForGate,
    totals,
    untested,
  };
}
