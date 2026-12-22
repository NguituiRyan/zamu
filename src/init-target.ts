import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { ZamuConfig } from './config.ts';
import type { Exec } from './exec.ts';

export interface InitTargetOptions {
  config: ZamuConfig;
  cwd: string;
  exec: Exec;
  yes: boolean;
  out: (line: string) => void;
}

interface Target {
  exec: Exec;
  cwd: string;
  repo: string;
  nightBranch: string;
}

interface SonarFile {
  path: string;
  text: string;
}

const TEMPLATE = fileURLToPath(new URL('../templates/zamu-gate.yml', import.meta.url));
const TEMPLATE_BRANCH = 'branches: [night-shift]';
const WORKFLOW_PATH = '.github/workflows/zamu-gate.yml';
const SONAR_PATH = 'sonar-project.properties';

// Builds sonar-project.properties from the config: project key, sources ".", exclusions node_modules only.
export function sonarPropertiesFromConfig(projectKey: string): string {
  return [`sonar.projectKey=${projectKey}`, 'sonar.sources=.', 'sonar.exclusions=node_modules', ''].join('\n');
}

// The gate workflow with its branch trigger set to the configured night branch.
export function gateWorkflow(template: string, nightBranch: string): string {
  return template.replaceAll(TEMPLATE_BRANCH, `branches: [${nightBranch}]`);
}

function planLines(options: InitTargetOptions): string[] {
  const { repo, nightBranch } = options.config.target;
  const { projectKey } = options.config.sonar;
  return [
    `target: ${repo}, night branch: ${nightBranch}`,
    `would create ${nightBranch} from the head of the default branch, unless it already exists`,
    `would put ${WORKFLOW_PATH} on ${nightBranch} from templates/zamu-gate.yml`,
    `would keep ${SONAR_PATH} on ${nightBranch} when it is already there, whatever it holds; otherwise put one generated from the config (projectKey ${projectKey}, sources ., exclusions node_modules)`,
    'nothing written; run again with --yes to do it',
  ];
}

// Runs gh and returns stdout; a non-zero exit is an error with gh's own message.
async function gh(target: Target, args: string[]): Promise<string> {
  const result = await target.exec(['gh', ...args], { cwd: target.cwd });
  if (result.code !== 0) {
    throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${result.stderr.trim() || `exit ${result.code}`}`);
  }
  return result.stdout;
}

// Like gh, but a 404 means the thing is not there and yields undefined.
async function ghIfExists(target: Target, args: string[]): Promise<string | undefined> {
  const result = await target.exec(['gh', ...args], { cwd: target.cwd });
  if (result.code === 0) return result.stdout;
  if (/HTTP 404|Not Found/i.test(result.stderr)) return undefined;
  throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${result.stderr.trim() || `exit ${result.code}`}`);
}

async function defaultBranchOf(target: Target): Promise<string> {
  const repo = JSON.parse(await gh(target, ['api', `repos/${target.repo}`])) as { default_branch: string };
  return repo.default_branch;
}

// Creates the night branch from the default branch's head unless it already exists.
async function ensureNightBranch(target: Target, defaultBranch: string): Promise<string> {
  const existing = await ghIfExists(target, ['api', `repos/${target.repo}/git/ref/heads/${target.nightBranch}`]);
  if (existing !== undefined) return `${target.nightBranch} kept (already exists)`;
  const head = JSON.parse(
    await gh(target, ['api', `repos/${target.repo}/git/ref/heads/${defaultBranch}`]),
  ) as { object: { sha: string } };
  await gh(target, [
    'api',
    '-X',
    'POST',
    `repos/${target.repo}/git/refs`,
    '-f',
    `ref=refs/heads/${target.nightBranch}`,
    '-f',
    `sha=${head.object.sha}`,
  ]);
  return `${target.nightBranch} created from ${defaultBranch}`;
}

// Puts one file on the night branch. A file already holding the same text is left alone.
async function putFile(target: Target, file: SonarFile): Promise<string> {
  const path = `repos/${target.repo}/contents/${file.path}?ref=${target.nightBranch}`;
  const existing = await ghIfExists(target, ['api', path]);
  const current = existing === undefined ? undefined : (JSON.parse(existing) as { sha: string; content: string });
  if (current !== undefined && Buffer.from(current.content, 'base64').toString('utf8') === file.text) {
    return `${file.path} left alone (same text)`;
  }
  const args = [
    'api',
    '-X',
    'PUT',
    `repos/${target.repo}/contents/${file.path}`,
    '-f',
    `message=Add ${file.path} for Zamu`,
    '-f',
    `content=${Buffer.from(file.text, 'utf8').toString('base64')}`,
    '-f',
    `branch=${target.nightBranch}`,
  ];
  if (current !== undefined) args.push('-f', `sha=${current.sha}`);
  await gh(target, args);
  return current === undefined ? `${file.path} added` : `${file.path} updated`;
}

// A sonar-project.properties already on the night branch is kept whatever it holds; otherwise the generated one goes on.
async function sonarLine(target: Target, projectKey: string): Promise<string> {
  const existing = await ghIfExists(target, ['api', `repos/${target.repo}/contents/${SONAR_PATH}?ref=${target.nightBranch}`]);
  if (existing !== undefined) return `${SONAR_PATH} kept (already on ${target.nightBranch}, not overwritten)`;
  return putFile(target, { path: SONAR_PATH, text: sonarPropertiesFromConfig(projectKey) });
}

async function workflowFile(nightBranch: string): Promise<SonarFile> {
  const template = await readFile(TEMPLATE, 'utf8');
  return { path: WORKFLOW_PATH, text: gateWorkflow(template, nightBranch) };
}

// Prepares the target repository for its first night through gh only. It never writes to the default branch.
export async function initTarget(options: InitTargetOptions): Promise<void> {
  if (!options.yes) {
    for (const line of planLines(options)) options.out(line);
    return;
  }
  const target: Target = {
    exec: options.exec,
    cwd: options.cwd,
    repo: options.config.target.repo,
    nightBranch: options.config.target.nightBranch,
  };
  const defaultBranch = await defaultBranchOf(target);
  if (target.nightBranch === defaultBranch) {
    throw new Error(`refusing to use ${defaultBranch} as the night branch: it is the default branch`);
  }
  const workflow = await workflowFile(target.nightBranch);
  options.out(await ensureNightBranch(target, defaultBranch));
  options.out(await putFile(target, workflow));
  options.out(await sonarLine(target, options.config.sonar.projectKey));
  options.out(`gh secret set SONAR_TOKEN --repo ${target.repo}`);
  options.out(`gh variable set SONAR_ORG --repo ${target.repo}`);
}
