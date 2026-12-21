# Zamu: the brief

*Zamu* is Swahili for "shift" or "turn". A *zamu ya usiku* is a night shift.

This is the plan the project is built from. Tirion writes the code; this file is what it is asked to build.

## The chore

Every team has a SonarQube backlog nobody wants to pick up: nested ternaries, dead code, missing `readonly`,
functions that grew too long. Zamu pays it down overnight, one small pull request at a time, on a branch of its own.
In the morning a person finds one pull request to accept or refuse, and a report that says what went wrong as well as
what went right.

## The rules it never breaks

1. It never writes to the target repository's default branch. Work lands on a **night branch** (default `night-shift`).
2. Every code change is written by Tirion. No Omega agent edits files.
3. Nothing merges into the night branch unless, for that exact commit, the local checks pass, SonarQube's quality gate
   is `OK`, and the inspector approves. The first two are decided in code: a model can refuse a change that passed them,
   and can never wave through one that failed.
4. A change that touches files outside its ticket, deletes tests, edits config or lockfiles, or is larger than the limit
   is refused in code, before it is pushed.
5. Finished work is never repeated after a crash.
6. It stops taking tickets when the spending cap or the end of the shift is reached.

## The crew

| Role | What it is | What it does |
| --- | --- | --- |
| **Scout** | Omega agent | Reads the open SonarQube issues, already grouped by file and rule in code. Decides which groups are safe to do unattended, in what order, and writes a one-line hint for each. |
| **Fundi** (craftsperson) | Tirion, run by Omega as a supervised command-line worker | Fixes one ticket in the working copy. |
| **Inspector** | Omega agent | Reads the diff, the check results and SonarQube's verdict. Answers `approve`, `send_back` with a reason, or `park`. |
| **Clerk** | Omega agent | Writes the opening lines of the morning report from facts computed in code. |

## One ticket, seven steps

Each ticket attempt is one Omega workflow (`defineWorkflow` + `AgentWorkflowRunner`), checkpointed to disk after every step.

1. `prepare`: put the working copy on a fresh ticket branch cut from the night branch.
2. `fix`: Fundi (Tirion) makes the change.
3. `check`: scope guard, then the target's own checks (types, tests), then commit.
4. `submit`: push, and open or find the pull request into the night branch.
5. `gate`: wait for SonarQube's analysis of that exact commit, read the quality gate and the pull request's issues.
6. `inspect`: the Inspector's verdict.
7. `land`: merge, or send back once with the reason, or park the pull request for a person.

A ticket gets at most two attempts. A second attempt is a new workflow run whose input carries the feedback.

Every step must be safe to run twice, because the step in flight when the process dies runs again:
- `fix` gives Tirion a session id derived from the ticket and attempt, and reopens it with `--resume-existing`, so a
  killed Tirion run carries on in its own session.
- `check` does not commit twice when the tree is clean and the ticket commit exists.
- `submit` finds an existing pull request by its branch.
- `land` treats an already merged pull request as done.

## Files on disk

`runs/<night-id>/` holds everything about one night:
- `night-shift.log`: one readable line per event, local time with offset, `<time> | <who> | <text>`.
- `events.jsonl`: the same events as JSON.
- `ledger.json`: the night's tickets and their state. Written to a temporary file, then renamed.
- `checkpoints/<ticket>-<attempt>.json`: the last Omega checkpoint of that attempt.
- `morning-report.md` and `morning-report.html`.

`zamu start` is the only command needed. If the newest night did not finish, it resumes that night and says so:
`picked up T-007 from step 4 of 7 (submit)`.

## Code conventions

- Node 24, TypeScript run directly by Node (type stripping): only erasable syntax, `.ts` import extensions, `import type`.
- Packages: `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`. Never the `@omega` scope.
- No other runtime dependencies. Tests use `node:test` and `node:assert/strict`.
- Small modules, dependencies passed in (clock, fetch, process runner), so everything can be tested without a network.
- Must work on Windows, macOS and Linux.
- Functions stay under SonarQube's cognitive complexity limit of 15. No nested ternaries. No secrets in logs.
