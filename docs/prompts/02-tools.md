Read AGENTS.md and docs/BRIEF.md, then the modules already in src/. Now add the hands of the crew: the modules that touch SonarQube, git, GitHub and Tirion. No Omega agents yet.

Write these modules, each with tests under test/ that use injected fakes, never the network:

1. src/exec.ts: run(command: string[], { cwd, env, input, timeoutMs, signal }) -> { code, stdout, stderr, timedOut }. No shell, except that on Windows npm and npx are run through cmd.exe /d /s /c with safe quoting. Export a type Exec so other modules take it as a dependency. Kill the whole process tree on timeout (taskkill /T /F on Windows, process group elsewhere).

2. src/sonar.ts: createSonar({ host, token, organization, projectKey, fetch, sleep }) with:
   - openIssues(): GET /api/issues/search?componentKeys=<projectKey>&organization=<org>&resolved=false&ps=500&p=N, following paging.total. Map each issue to { key, rule, file (component without the "<projectKey>:" prefix), line, message, severity, type, debtMinutes }. "effort" is text such as "5min", "1h30min", "2h" or missing.
   - pullRequestAnalysis(prKey): GET /api/project_pull_requests/list?project=<projectKey>, find key === prKey, return { sha: commit.sha, analysedAt: analysisDate, gate: status.qualityGateStatus } or undefined.
   - waitForGate({ pr, sha, timeoutMs, pollMs, signal }): poll until the analysis of exactly that sha exists, then return { status: "OK" | "ERROR", conditions (from /api/qualitygates/project_status?projectKey=&pullRequest=), issues: the pull request's open issues (/api/issues/search with pullRequest=), url: "<host>/summary/new_code?id=<projectKey>&pullRequest=<pr>" }. On timeout return { status: "TIMEOUT" }.
   - totals(): GET /api/measures/component?component=&metricKeys=violations,sqale_index,ncloc -> { issues, debtMinutes, lines }.
   Bearer token auth. Every request retries on network errors, 429 and 5xx with backoff that grows to 60 s and keeps trying for up to 30 minutes, because the network may drop overnight; a 401 or 403 fails at once with a clear message that never contains the token.

3. src/workspace.ts: createWorkspace({ exec, dir, repo, nightBranch }) wraps git in the target's working copy:
   - ensure(): clone if missing (https URL of the GitHub repo), fetch, check that the night branch exists on origin, and that the origin URL matches repo.
   - startBranch(branch): fetch, then checkout -B branch origin/<nightBranch>, and clean untracked files (never -x, so node_modules stays). keepBranch(branch): true when HEAD is already on that branch (used to resume).
   - changes(): files changed against origin/<nightBranch>, committed or not, untracked included: { path, added, removed, status }[], and diff(maxChars) as text.
   - commit(message): add and commit what changed, as author "Zamu Night Crew <zamu@users.noreply.github.com>"; returns the sha; when the tree is clean returns the current sha.
   - push(branch): push with --force-with-lease. It must throw if asked to push the night branch or a repository default branch.
   - syncNight(): fetch and return the sha of origin/<nightBranch>.

4. src/github.ts: createGitHub({ exec, repo, nightBranch }) using the gh command line:
   - ensurePullRequest({ branch, title, body }): return the open or merged pull request for that head branch if one exists, else create one whose base is nightBranch. { number, url, state }.
   - merge(number, sha): squash merge with --match-head-commit <sha>, delete the branch. If it is already merged return without error. Before merging it reads the pull request again and refuses when the base is not nightBranch.
   - comment(number, body), label(number, name) (creating the label if missing).

5. src/guard.ts: checkScope({ changes, ticket, limits }) -> { ok, reasons: string[] }. Refuses: no change at all; more than limits.maxFiles files or limits.maxChangedLines lines; a file matching limits.handsOff; deleted files; package.json, lockfiles, tsconfig, eslint config, .github/** or .env*; a test file with more lines removed than added; and any diff that adds a suppression ("NOSONAR", "eslint-disable", "@ts-ignore", "@ts-expect-error", "@ts-nocheck"). The ticket's own file must be among the changes.

6. src/tirion.ts: createFundi({ exec or an Omega SubagentSupervisor, config, dir, sessionsPath }). Use Omega for this: createShellSubagentProfile, LocalSandbox and SubagentSupervisor with a FileSubagentSessionStore from @future-agi/omega-core (read their type declarations in node_modules, and ../omega-docs/how-to/multi-agent/supervise-cli-coding-agents.md). fix({ ticket, attempt, feedback, lessons }) runs:
   tirion --prompt - --session-id <id> --resume-existing --mode build --access workspace --prompt-permission-mode fail-on-ask --no-subagents --build-provider-profile <profile> --build-base-model <model> --timeout <seconds> --format text --result-file <file>
   with the task on standard input, in the target's working copy. The session id is a plain string made from night id, ticket id and attempt (letters, digits and hyphens; it must not start with "sess_"), so a killed run is reopened with its memory. Tested with Tirion 0.6.0: after a kill, the same command with the same id goes on where it stopped. Before the first launch write a small marker file next to the result file; when the marker already exists, put this in front of the task: "You were interrupted while doing this task. Look at the working copy, keep what is already right, and finish it." It returns { status: "done" | "failed" | "timeout", session, costUsd (usage.session.estimated_usd_micros / 1e6 from the result file), summary (final_text), omegaSession }. Only ANTHROPIC_API_KEY and TIRION_HOME from the parent environment reach Tirion, never SONAR_TOKEN or a GitHub token.
   Export buildTask(ticket, feedback, lessons): a clear instruction that names the file, each issue with its line and message and rule, the hint, lessons from earlier tickets, and the limits: change only what the issues need, keep behaviour the same, no suppressions, no new dependencies, no config changes, no commits, run the project's type check if quick, finish with one sentence saying what changed.

Run the type check and all the tests, and fix what fails. Do not commit.
