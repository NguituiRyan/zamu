import { readFile } from 'node:fs/promises';
import {
  AgentWorkflowRunner,
  FileWorkflowRunStore,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  workflowEdge,
  type AgentSpec,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowRunOutput,
  type AgentWorkflowStreamEvent,
  type JsonValue,
  type OmegaRuntime,
  type ToolDefinition,
  type ToolRegistry,
} from '@future-agi/omega-core';
import { coveredLines, judgeCoverage } from '../covered.ts';
import { writeFileAtomic } from '../files.ts';
import { checkScope, type ScopeLimits } from '../guard.ts';
import type { GitHub } from '../github.ts';
import type { Ticket } from '../ledger.ts';
import type { Sonar } from '../sonar.ts';
import type { Fundi, FundiResult } from '../tirion.ts';
import type { Workspace } from '../workspace.ts';

export type Outcome = 'landed' | 'send_back' | 'parked';
export interface AttemptResult {
  outcome: Outcome;
  reason: string;
  pr?: number;
  prUrl?: string;
  // For a tests ticket: how many of its untested lines the coverage run shows as run.
  covered?: number;
}

// The target's coverage run: the report's text when it ran, or why it could not.
export interface CoverageRun {
  ok: boolean;
  reason?: string;
  lcov?: string;
}
export interface Verdict {
  verdict: 'approve' | 'send_back' | 'park';
  reason: string;
}

export interface AttemptDeps {
  workspace: Pick<Workspace, 'startBranch' | 'changes' | 'diff' | 'snapshot' | 'commit' | 'push'>;
  github: GitHub;
  sonar: Pick<Sonar, 'waitForGate'>;
  fundi: Fundi;
  runChecks: () => Promise<{ ok: boolean; reason?: string }>;
  // For a tests ticket, after the checks: runs the target's coverage command and reads its report.
  coverage?: () => Promise<CoverageRun>;
  // Reads a file of the working copy, so the Inspector can see the source of a tests ticket.
  readSource?: (file: string) => Promise<string>;
  // Drops the working copy's uncommitted changes, used when Tirion says the code itself is wrong.
  discard?: () => Promise<void>;
  limits: ScopeLimits;
  // For a tests ticket: the most changed lines allowed, from target.tests.maxLines.
  testMaxLines?: number;
  runtime: OmegaRuntime;
  inspector: Parameters<typeof agentStep>[1] & { readonly spec: AgentSpec };
  runStorePath: string;
  gate: { timeoutMs: number; pollMs: number };
  diffChars: number;
}

// What a step event records, so the report can count finished steps per ticket and attempt.
export type StepData = { ticket: string; attempt: number; step: string; status: 'finished' | 'failed' };

// A tool says its outcome in one short log line, such as "checks passed".
export type Say = (step: string, text: string) => void;

export interface AttemptOptions {
  ticket: Ticket;
  attempt: number;
  feedback?: string;
  checkpointFile: string;
  deps: AttemptDeps;
  onStep?: (line: string, data?: StepData) => void;
}

interface SavedAttempt {
  ticketId: string;
  attempt: number;
  checkpoint?: AgentWorkflowCheckpoint;
  finished?: AttemptResult;
}

interface StepOk {
  ok: boolean;
  reason?: string;
}

export interface DecideInput {
  fix: StepOk | null;
  check: (StepOk & { sha?: string }) | null;
  submit: (StepOk & { pr?: number }) | null;
  gate: { status?: string; sha?: string; reason?: string } | null;
  inspect: Verdict | null;
}

function back(reason: string): AttemptResult {
  return { outcome: 'send_back', reason };
}

function park(reason: string): AttemptResult {
  return { outcome: 'parked', reason };
}

function judgeGate(gate: DecideInput['gate'], sha: string | undefined): AttemptResult | undefined {
  if (gate === null) return park('no quality gate result');
  if (gate.status === 'TIMEOUT') return park(gate.reason || 'SonarQube did not finish in time');
  if (gate.status === 'ERROR') return back(gate.reason || 'the quality gate is ERROR');
  if (gate.status !== 'OK') return park(`unexpected quality gate status ${gate.status}`);
  if (gate.sha !== sha) return park('the quality gate is for another commit');
  return undefined;
}

function judgeInspector(inspect: Verdict | null): AttemptResult {
  if (inspect === null) return park('no inspector verdict');
  if (inspect.verdict === 'approve') return { outcome: 'landed', reason: 'checks passed, the gate is OK and the inspector approved' };
  if (inspect.verdict === 'send_back') return back(inspect.reason);
  return park(inspect.reason);
}

/** The one rule for landing: a merge needs passing checks, an OK gate for that exact commit and an approving inspector. */
export function decide(input: DecideInput): AttemptResult {
  const { fix, check, submit, gate, inspect } = input;
  if (!fix?.ok) return back(fix?.reason || 'the fix did not finish');
  if (!check?.ok) return back(check?.reason || 'the checks did not run');
  if (!submit?.ok) return back(submit?.reason || 'the branch was not pushed');
  return judgeGate(gate, check.sha) ?? judgeInspector(inspect);
}

/** Reads the inspector's JSON answer. An answer that cannot be read is a park, never an approval. */
export function readVerdict(text: string | null): Verdict | null {
  if (text === null) return null;
  const unreadable: Verdict = { verdict: 'park', reason: 'the inspector answer was unreadable' };
  const parsed = parseJson(text);
  return isVerdict(parsed) ? parsed : unreadable;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isVerdict(value: unknown): value is Verdict {
  if (!isRecord(value)) return false;
  const known = value.verdict === 'approve' || value.verdict === 'send_back' || value.verdict === 'park';
  return known && typeof value.reason === 'string';
}

function isAttemptResult(value: unknown): value is AttemptResult {
  if (!isRecord(value)) return false;
  const known = value.outcome === 'landed' || value.outcome === 'send_back' || value.outcome === 'parked';
  return known && typeof value.reason === 'string';
}

function prTitle(ticket: Ticket): string {
  return `Zamu: ${ticket.ruleName ?? ticket.rule} in ${ticket.file}`;
}

function prBody(ticket: Ticket): string {
  const issues = ticket.issues.map((issue) => `- line ${issue.line ?? '?'}: ${issue.message}`);
  return [`Fixes ${ticket.id} (${ticket.rule}) in \`${ticket.file}\`.`, '', ...issues].join('\n');
}

function commitMessage(ticket: Ticket): string {
  return `${prTitle(ticket)} (${ticket.id})`;
}

// Each tool is safe to run twice: prepare resets the branch, fix resumes Tirion's session, check
// commits only what is still uncommitted, and submit and merge can be repeated.
function prepareTool(ticket: Ticket, deps: AttemptDeps, say: Say) {
  return tool({
    name: 'prepare',
    description: 'Check out the ticket branch from the night branch.',
    inputSchema: {},
    execute: async () => {
      await deps.workspace.startBranch(ticket.branch);
      say('prepare', `branch ${ticket.branch} ready`);
      return { ok: true, reason: '', branch: ticket.branch };
    },
  });
}

const FOUND = 'FOUND: ';

// Tirion's one-line answer that the code itself looks wrong: the text after FOUND, or undefined.
function foundReason(result: FundiResult): string | undefined {
  if (result.status !== 'done' || !result.summary.startsWith(FOUND)) return undefined;
  return result.summary.slice(FOUND.length).trim() || 'Tirion found a problem in the code';
}

function fixTool(ticket: Ticket, attempt: number, feedback: string | undefined, deps: AttemptDeps, say: Say) {
  return tool({
    name: 'fix',
    description: 'Let Tirion change the file for this ticket.',
    inputSchema: {},
    execute: async () => {
      const started = Date.now();
      const result = await deps.fundi.fix({ ticket, attempt, feedback });
      // A refused or unstarted model call throws, so the attempt keeps its checkpoint and uses no attempt up.
      if (result.status === 'refused' || result.status === 'unstarted') throw new Error(result.summary);
      const found = foundReason(result);
      if (found !== undefined) {
        await deps.discard?.();
        say('fix', `Tirion found a problem in the code: ${found}`);
        return { ok: false, reason: found, found: true, status: result.status, session: result.session, costUsd: result.costUsd };
      }
      const ok = result.status === 'done';
      if (ok) {
        const files = (await deps.workspace.changes()).length;
        const seconds = Math.round((Date.now() - started) / 1000);
        say('fix', `Tirion changed ${files} file(s), $${result.costUsd.toFixed(3)}, ${seconds} s`);
      } else {
        say('fix', result.summary);
      }
      return { ok, reason: ok ? '' : result.summary, found: false, status: result.status, session: result.session, costUsd: result.costUsd };
    },
  });
}

function checkFailed(say: Say, reason: string) {
  say('check', reason);
  return { ok: false, reason, sha: '', brief: '' };
}

interface CoverageCheck {
  ok: boolean;
  reason: string;
  covered: number;
  total: number;
}

// A tests ticket passes only when its coverage run shows enough of its untested lines as run. Other tickets have no such check.
async function coverageOf(ticket: Ticket, deps: AttemptDeps): Promise<CoverageCheck | undefined> {
  if (ticket.kind !== 'tests' || !ticket.untested) return undefined;
  const total = ticket.untested.lines.length;
  const run = deps.coverage ? await deps.coverage() : { ok: false, reason: 'no coverage command is configured' };
  if (!run.ok) return { ok: false, reason: run.reason ?? 'the coverage run failed', covered: 0, total };
  const judged = judgeCoverage(ticket.untested.lines, coveredLines(run.lcov ?? '', ticket.file));
  return { ok: judged.ok, reason: judged.reason, covered: judged.covered, total };
}

const SOURCE_CHARS = 20_000;

// What the Inspector needs to judge a tests ticket: its kind, its untested line numbers and the source file's text.
export function testsEvidence(ticket: Ticket, source: string): string {
  if (ticket.kind !== 'tests' || !ticket.untested) return '';
  const lines = ticket.untested.lines.join(', ');
  return `\n\nKind: tests\nUntested line numbers of ${ticket.file}: ${lines}\nSource of ${ticket.file}:\n${source.slice(0, SOURCE_CHARS)}`;
}

async function checkBrief(ticket: Ticket, deps: AttemptDeps, changes: readonly { path: string }[], diff: string): Promise<string> {
  const files = changes.map((change) => change.path).join('\n');
  const source = ticket.kind === 'tests' && deps.readSource ? await deps.readSource(ticket.file).catch(() => '') : '';
  return `Checks: passed.\nChanged files:\n${files}\n\nDiff:\n${diff}${testsEvidence(ticket, source)}`;
}

function checkTool(ticket: Ticket, deps: AttemptDeps, say: Say) {
  return tool({
    name: 'check',
    description: 'Check the scope, run the target checks and commit the fix.',
    inputSchema: {},
    execute: async () => {
      const changes = await deps.workspace.changes();
      const diff = await deps.workspace.diff(deps.diffChars);
      const paths = changes.map((change) => change.path);
      const scope = checkScope({ changes, diff, ticket, limits: deps.limits, testMaxLines: deps.testMaxLines });
      if (!scope.ok) return checkFailed(say, `scope: ${scope.reasons.join('; ')}`);
      const seen = await deps.workspace.snapshot(paths);
      const checks = await deps.runChecks();
      if (!checks.ok) return checkFailed(say, `checks failed: ${checks.reason ?? ''}`);
      const coverage = await coverageOf(ticket, deps);
      if (coverage !== undefined && !coverage.ok) {
        return { ...checkFailed(say, `coverage: ${coverage.reason}`), covered: coverage.covered };
      }
      if ((await deps.workspace.snapshot(paths)) !== seen) {
        return checkFailed(say, 'a checked file changed while the checks ran; nothing was committed');
      }
      const sha = await deps.workspace.commit(commitMessage(ticket), paths);
      say('check', coverage === undefined ? 'checks passed' : `checks passed, ${coverage.covered} of ${coverage.total} untested lines are now tested`);
      const brief = await checkBrief(ticket, deps, changes, diff);
      return { ok: true, reason: '', sha, brief, ...(coverage === undefined ? {} : { covered: coverage.covered }) };
    },
  });
}

function submitTool(ticket: Ticket, deps: AttemptDeps, say: Say) {
  return tool({
    name: 'submit',
    description: 'Push the ticket branch and open or update its pull request.',
    inputSchema: {},
    execute: async () => {
      await deps.workspace.push(ticket.branch);
      const pr = await deps.github.ensurePullRequest({ branch: ticket.branch, title: prTitle(ticket), body: prBody(ticket) });
      const ok = pr.state === 'OPEN';
      say('submit', ok ? `pull request #${pr.number}` : `pull request ${pr.number} is ${pr.state}`);
      return { ok, reason: ok ? '' : `pull request ${pr.number} is ${pr.state}`, pr: pr.number, url: pr.url };
    },
  });
}

function gateTool(deps: AttemptDeps, say: Say) {
  return tool({
    name: 'gate',
    description: 'Wait for the SonarQube quality gate of this exact commit.',
    inputSchema: { check: 'object', submit: 'object' },
    execute: async (input: { check: { sha: string }; submit: { pr: number } }) => {
      const sha = input.check.sha;
      const outcome = await deps.sonar.waitForGate({
        pr: String(input.submit.pr),
        sha,
        timeoutMs: deps.gate.timeoutMs,
        pollMs: deps.gate.pollMs,
      });
      if (outcome.status === 'TIMEOUT') {
        say('gate', 'SonarQube timed out');
        return { ok: false, status: 'TIMEOUT', sha, reason: `SonarQube did not analyse ${sha} in time`, brief: 'Quality gate: TIMEOUT' };
      }
      const failing = outcome.conditions.filter((condition) => condition.status === 'ERROR').map((condition) => condition.metric);
      const reason = outcome.status === 'OK' ? '' : `quality gate ERROR: ${failing.join(', ') || 'see SonarQube'}`;
      const issues = outcome.issues.slice(0, 30).map((issue) => `${issue.file}:${issue.line ?? '?'} ${issue.rule} ${issue.message}`);
      const brief = `Quality gate: ${outcome.status}.\nIssues:\n${issues.join('\n') || 'none'}`;
      say('gate', outcome.status === 'OK' ? `quality gate ${outcome.status}` : reason);
      return { ok: outcome.status === 'OK', status: outcome.status, sha, reason, brief };
    },
  });
}

function landTool(ticket: Ticket, deps: AttemptDeps, say: Say) {
  return tool<LandInput, LandOutput>({
    name: 'land',
    description: 'Decide in code whether to merge, send the ticket back or park it.',
    inputSchema: { fix: 'object?', check: 'object?', submit: 'object?', gate: 'object?', inspect: 'string?' },
    execute: async (input: LandInput) => {
      const fix = readStep(input.fix);
      // Tirion found the code wrong: park at once, with no second attempt.
      if (fix?.found) return { outcome: 'parked', reason: fix.reason ?? '' };
      const check = readStep(input.check);
      const submit = readStep(input.submit);
      // The gate passed, so the inspector ran. No answer means its call failed: the run fails with that error, so it can wait.
      if (typeof input.inspect !== 'string' && readStep(input.gate)?.ok === true) {
        throw new Error('the inspector gave no answer');
      }
      const verdict = readVerdict(typeof input.inspect === 'string' ? input.inspect : null);
      if (verdict !== null) say('inspect', `${verdict.verdict}: ${verdict.reason}`);
      const decision = decide({
        fix,
        check,
        submit,
        gate: readStep(input.gate),
        inspect: verdict,
      });
      if (decision.outcome === 'landed' && submit?.pr !== undefined && check?.sha) {
        await deps.github.merge(submit.pr, check.sha);
      }
      if (decision.outcome === 'parked' && submit?.pr !== undefined) {
        await deps.github.label(submit.pr, 'needs-you');
        await deps.github.comment(submit.pr, `Parked: ${decision.reason}`);
      }
      return {
        outcome: decision.outcome,
        reason: decision.reason,
        pr: submit?.pr,
        prUrl: submit?.url,
        ...(check?.covered === undefined ? {} : { covered: check.covered }),
      };
    },
  });
}

type LandOutput = { outcome: Outcome; reason: string; pr?: number; prUrl?: string; covered?: number };

// Tool inputs are JSON. A step that did not run arrives as null, so each one is read with readStep.
type LandInput = {
  fix: JsonValue;
  check: JsonValue;
  submit: JsonValue;
  gate: JsonValue;
  inspect: JsonValue;
};

interface Step {
  ok: boolean;
  reason?: string;
  sha?: string;
  pr?: number;
  url?: string;
  status?: string;
  found?: boolean;
  covered?: number;
}

function readStep(value: unknown): Step | null {
  if (!isRecord(value)) return null;
  return {
    ok: value.ok === true,
    reason: typeof value.reason === 'string' ? value.reason : undefined,
    sha: typeof value.sha === 'string' ? value.sha : undefined,
    pr: typeof value.pr === 'number' ? value.pr : undefined,
    url: typeof value.url === 'string' ? value.url : undefined,
    status: typeof value.status === 'string' ? value.status : undefined,
    found: value.found === true,
    covered: typeof value.covered === 'number' ? value.covered : undefined,
  };
}

interface AttemptTools {
  prepare: ToolDefinition;
  fix: ToolDefinition;
  check: ToolDefinition;
  submit: ToolDefinition;
  gate: ToolDefinition;
  land: ToolDefinition;
}

function attemptTools(
  ticket: Ticket,
  attempt: number,
  feedback: string | undefined,
  deps: AttemptDeps,
  say: Say,
): AttemptTools {
  return {
    prepare: prepareTool(ticket, deps, say),
    fix: fixTool(ticket, attempt, feedback, deps, say),
    check: checkTool(ticket, deps, say),
    submit: submitTool(ticket, deps, say),
    gate: gateTool(deps, say),
    land: landTool(ticket, deps, say),
  };
}

// The runner looks each tool step up by name in the runtime's registry, so this attempt's tools are
// registered for the run and removed after it. Attempts run one at a time on a runtime.
async function withTools<T>(registry: ToolRegistry, list: ToolDefinition[], run: () => Promise<T>): Promise<T> {
  for (const definition of list) registry.register(definition);
  try {
    return await run();
  } finally {
    for (const definition of list) registry.unregister(definition.name);
  }
}

function buildWorkflow(ticket: Ticket, attempt: number, tools: AttemptTools, deps: AttemptDeps): AgentWorkflow {
  const steps = [
    inputStep('input'),
    toolStep('prepare', tools.prepare, { arguments: {} }),
    toolStep('fix', tools.fix, { arguments: {} }),
    toolStep('check', tools.check, { arguments: {} }),
    toolStep('submit', tools.submit, { arguments: {} }),
    toolStep('gate', tools.gate, {
      arguments: { check: '{{nodes.check.content}}', submit: '{{nodes.submit.content}}' },
    }),
    agentStep('inspect', deps.inspector, {
      input:
        `Ticket ${ticket.id}: ${ticket.rule} in ${ticket.file}, attempt ${attempt}.\n` +
        'Changes and checks:\n{{nodes.check.content.brief}}\n' +
        'SonarQube:\n{{nodes.gate.content.brief}}',
    }),
    toolStep('land', tools.land, {
      arguments: {
        fix: '{{nodes.fix.content}}',
        check: '{{nodes.check.content}}',
        submit: '{{nodes.submit.content}}',
        gate: '{{nodes.gate.content}}',
        inspect: '{{nodes.inspect.content}}',
      },
    }),
    outputStep('output', { inputFrom: 'nodes.land.content' }),
  ];
  const edges = [
    workflowEdge('input', 'prepare'),
    workflowEdge('prepare', 'fix'),
    workflowEdge('fix', 'check', { kind: 'branch', condition: { path: 'output.content.ok', equals: true } }),
    workflowEdge('fix', 'land', { kind: 'fallback' }),
    workflowEdge('check', 'submit', { kind: 'branch', condition: { path: 'output.content.ok', equals: true } }),
    workflowEdge('check', 'land', { kind: 'fallback' }),
    workflowEdge('submit', 'gate', { kind: 'branch', condition: { path: 'output.content.ok', equals: true } }),
    workflowEdge('submit', 'land', { kind: 'fallback' }),
    workflowEdge('gate', 'inspect', { kind: 'branch', condition: { path: 'output.content.ok', equals: true } }),
    workflowEdge('gate', 'land', { kind: 'fallback' }),
    workflowEdge('inspect', 'land'),
    workflowEdge('land', 'output'),
  ];
  return defineWorkflow({ id: `ticket-${ticket.id}`, name: `Ticket ${ticket.id}`, outputNodeId: 'output', steps, edges }).workflow;
}

async function readSaved(file: string, ticketId: string, attempt: number): Promise<SavedAttempt | undefined> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  const parsed = parseJson(text);
  if (!isRecord(parsed) || parsed.ticketId !== ticketId || parsed.attempt !== attempt) return undefined;
  return {
    ticketId,
    attempt,
    checkpoint: parsed.checkpoint as AgentWorkflowCheckpoint | undefined,
    finished: isAttemptResult(parsed.finished) ? parsed.finished : undefined,
  };
}

async function saveRun(
  options: AttemptOptions,
  workflow: AgentWorkflow,
  input: { input: { ticketId: string; attempt: number } },
  run: AgentWorkflowRunOutput,
): Promise<void> {
  try {
    await new FileWorkflowRunStore(options.deps.runStorePath).save({ workflow, input, run, streamEvents: [] });
  } catch (error) {
    options.onStep?.(`${options.ticket.id} | run store save failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function failureOf(run: AgentWorkflowRunOutput): string {
  return run.steps.find((step) => step.status === 'failed')?.error ?? run.status;
}

/**
 * Runs one attempt at a ticket. Every checkpoint is saved to `checkpointFile`, so a later call for the
 * same attempt resumes it. A run that fails throws and keeps its checkpoint.
 */
export async function runAttempt(options: AttemptOptions): Promise<AttemptResult> {
  const { ticket, attempt, feedback, checkpointFile, deps, onStep } = options;
  const saved = await readSaved(checkpointFile, ticket.id, attempt);
  if (saved?.finished) return saved.finished;
  const say: Say = (step, text) =>
    onStep?.(`${ticket.id} | ${step}: ${text}`, { ticket: ticket.id, attempt, step, status: 'finished' });
  const tools = attemptTools(ticket, attempt, feedback, deps, say);
  const workflow = buildWorkflow(ticket, attempt, tools, deps);
  // journal: false on purpose. Every step is idempotent by design (see the tool comments above), so a
  // tool journal would only keep a second, stricter record of the same work.
  const runner = new AgentWorkflowRunner({
    runtime: deps.runtime,
    agents: [deps.inspector.spec],
    journal: false,
    onEvent: async (event: AgentWorkflowStreamEvent) => {
      if (event.kind === 'workflow.checkpointed' && event.checkpoint) {
        const record = { ticketId: ticket.id, attempt, checkpoint: event.checkpoint };
        await writeFileAtomic(checkpointFile, `${JSON.stringify(record, null, 2)}\n`);
      }
      // A finished step says its own outcome (see Say); only a failed step is reported here.
      if (event.nodeId && event.kind === 'workflow.step.failed') {
        onStep?.(`${ticket.id} | ${event.nodeId} failed`, { ticket: ticket.id, attempt, step: event.nodeId, status: 'failed' });
      }
    },
  });
  const input = { input: { ticketId: ticket.id, attempt } };
  const run = await withTools(deps.runtime.tools, Object.values(tools), () =>
    saved?.checkpoint
      ? runner.resume(workflow, input, { checkpoint: saved.checkpoint })
      : runner.run(workflow, input),
  );
  await saveRun(options, workflow, input, run);
  if (run.status !== 'succeeded') {
    throw new Error(`attempt ${attempt} of ${ticket.id} ${run.status}: ${failureOf(run)}`);
  }
  const result = isAttemptResult(run.output) ? run.output : park('the workflow returned no outcome');
  await writeFileAtomic(checkpointFile, `${JSON.stringify({ ticketId: ticket.id, attempt, finished: result }, null, 2)}\n`);
  return result;
}
