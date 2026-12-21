Read AGENTS.md, docs/BRIEF.md and docs/omega-facts.md, then every module in src/. Now build the crew on Omega and the shift that runs them. Omega's guides are in ../omega-docs (start with orchestration/workflows.md, how-to/workflows/resume-after-a-crash.md, components/structured-output.md, memory/index.md) and a crash-safe example in ../omega-cookbook/39-crash-safe-workflow/index.mjs. The npm packages are @future-agi/omega-core and @future-agi/omega-memory where the docs say @omega/core and @omega/memory.

1. src/crew/agents.ts: createOmega app plus three agents built with agent() and jsonObjectOutput: scout, inspector, clerk. The model provider comes from createProviderFromModel(config.agents.model); tests pass a scripted provider. All have tools: []. Track token usage of every call and turn it into dollars with a small price table for claude-haiku-5-5 (0.10 in, 0.50 out, 0.01 cache read, 0.125 cache write per million tokens) that config can override.
   - scout: input is numbered groups { n, file, rule, count, debtMinutes, messages }. Output { picks: [{ n, risk: "low" | "medium" | "high", hint }] }, best first. Instructions: prefer mechanical changes that cannot alter behaviour; high risk means leave it for a person.
   - inspector: input is the ticket, the diff, the check results and SonarQube's verdict and issues. Output { verdict: "approve" | "send_back" | "park", reason }. Instructions: look for changed behaviour, unrelated edits, and fixes that only hide the issue; say send_back only with one concrete instruction.
   - clerk: input is the night's facts as JSON. Output { headline, opening } of at most 60 words, dry humour allowed, no number that is not in the facts.

2. src/crew/plan.ts: groupIssues(issues, config) groups open issues by file and rule, drops handsOff files, non-source files and groups that are too large (more than 6 issues), and gives stable ids. planNight() asks the scout, drops high risk, checks every n exists, falls back to an order by debt when the scout's answer is unusable, and returns tickets T-001, T-002... with branch names "zamu/<night-id>/t-001-<rule>-<file slug>".

3. src/crew/ticket-workflow.ts: one ticket attempt as an Omega workflow made with defineWorkflow: input, prepare, fix, check, submit, gate, inspect, land, output. prepare, fix, check, submit, gate and land are tool steps, inspect is an agent step. Each tool returns { ok: boolean, reason?: string, ... }.
   Edges: prepare -> fix -> check; check -> submit only when ok, else straight to land; submit -> gate; gate -> inspect only when ok (status OK), else straight to land; fix -> check only when ok, else to land; inspect -> land; land -> output.
   land is the only step that decides, and it decides in code. It gets the outputs of fix, check, submit, gate and inspect as arguments and returns { outcome: "landed" | "send_back" | "parked", reason }. It merges only when check.ok, gate.status === "OK" for exactly check.sha, and the inspector said approve. Put that rule in one small pure function, decide(), with its own table of tests. Every tool must be safe to run twice, as the brief says.
   Use STEPS from src/ledger.ts. Export runAttempt({ ticket, attempt, feedback, checkpointFile, deps, onStep }) that saves each "workflow.checkpointed" event with writeFileAtomic, and resumes with runner.resume when a checkpoint file for that attempt exists. Use journal: false on the runner, because the steps are idempotent by design; say so in a comment.

   A failed run (run.status "failed", for example the network was gone for too long) makes runAttempt throw; its checkpoint stays, so the same attempt can be resumed later.

4. src/lessons.ts: what the crew learned, in a FileMemoryStore from @future-agi/omega-memory at .zamu/memory.json. remember({ rule, outcome, note, repo }) after each ticket, recall(rule) -> up to 3 notes for the next ticket with that rule.

5. src/shift.ts (add a ledger(): Ledger reader to the store in src/ledger.ts first): runShift({ config, deps, resume }) the night itself:
   - takes a lock file (pid, so a second start says who holds it; a dead pid's lock is taken over);
   - opens the newest unfinished night or creates one. On resume it adds to ledger.restarts and logs "system | picked up T-007 from step 4 of 7 (submit)";
   - a new night: record the baseline totals, plan the tickets, log the scout's picks;
   - then one ticket at a time until the shift ends, the spending cap is reached or nothing is left. A send_back starts attempt 2 with the feedback; after maxAttempts the ticket is parked with a comment and the label "needs-you";
   - a ticket that throws is parked with the reason; three failures in a row that look like the network make it wait and try again rather than burn through the list;
   - when nothing is left it patrols: every patrolMinutes it logs a line with the open issue count, and takes new tickets if new issues appeared, until the shift ends;
   - at the end it writes the report (src/report.ts comes later; take it as a dependency).
   On SIGINT or SIGTERM it logs that it was stopped and leaves the state as it is.

6. src/cli.ts: zamu start [--hours N] [--config path], zamu status, zamu doctor (checks node version, git, gh sign-in, tirion, tokens, the night branch and the SonarQube project, one line each).

Tests: a full night with fakes for SonarQube, GitHub, git and Tirion and a scripted model, including a crash test that throws away the runner in the middle of "submit" and shows that a new runShift continues with fix run exactly once and the pull request opened once. Also: gate ERROR never merges even when the inspector approves; the send_back path; the spending cap.

Run the type check and all the tests, and fix what fails. Do not commit.
