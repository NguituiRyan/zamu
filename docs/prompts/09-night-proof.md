Read AGENTS.md, docs/BRIEF.md and the modules in src/. A review found places where one bad minute could end or spoil an unattended night, and SonarQube's first analysis of this repository failed the quality gate. Fix both lists. Every item needs a test unless it says otherwise.

A. The night must survive bad minutes

1. src/shift-patrol.ts and the first plan in src/shift.ts: an error from SonarQube, the scout or planning (a 503, a timeout, no network) must not end the shift. Log one plain line and let the patrol try again after the normal interval. The issues that were not planned are not marked as seen.
2. src/shift-tickets.ts: notifyPark and lessons.remember are courtesies. When they fail, log one line and go on; the ticket keeps the status it was given.
3. isNetworkError in src/shift-tickets.ts misses what git and gh really print when a connection drops: "Could not resolve host", "error connecting to api.github.com", "Connection was reset", "Failed to connect to", "TLS connection", "HTTP 502/503/504", "timed out" from git or gh. A check command of the target that times out is not a network error.
4. Model errors that come through Omega and not through Tirion (an HTTP 400 that says "usage limits", 401, 403, 429, 529 "overloaded") must be treated like Tirion's refusals: wait and try again, never park a ticket or use up an attempt. Look at how @future-agi/omega-core reports a failed provider call in a workflow node and in a plain agent run, and test with a scripted provider that throws.
5. src/cli.ts prepares the working copy before the shift takes its lock, so a second "zamu start" disturbs the first one's files. Take the lock first, then prepare.
6. finishNight in src/shift.ts reads SonarQube's totals once more, so that "latest" is right even when the backlog lasted all night and no patrol ran. When that fails, keep the last known figures and log it.
7. The pull request for the morning: when the shift ends and the night branch is ahead of the default branch, src/github.ts opens one pull request from the night branch to the default branch, or updates the body of the open one. Title "Night shift: N fixes from <date>"; the body lists each landed ticket with its rule, file and pull request link, then the parked ones. Zamu never merges it: merge() must keep refusing it, and a test proves that. Its number and url go into the ledger as morningPullRequest, and the report's "Needs you" section starts with it. When it cannot be opened, log it and still write the report.
8. When the spending cap is reached, the shift does not end. It logs that once, starts no more tickets or model calls, and keeps patrolling SonarQube without a model until the shift time is over. The report says when the cap was reached.
9. A stop signal during a patrol's wait or a refusal's wait ends the wait at once.

B. SonarQube's findings. Fix the cause. Do not suppress, exclude or mark anything.

- BUG S9383 src/cli.ts, the last statement: the promise of main() has no rejection handler.
- BUG S5850 src/guard.ts line 37: group the parts of the regular expression.
- VULNERABILITY S4036 src/exec.ts line 53: the program is looked up through PATH. Resolve the command to an absolute path once, from PATH entries that are absolute, and start that path; on Windows honour PATHEXT and keep the way npm and npx are started. A command that is not found gives a clear error.
- VULNERABILITY S8707 src/config.ts line 205: the --config path must resolve to a .json file inside the current folder; anything else is refused with a clear message.
- CODE_SMELL S8786 (super-linear regular expressions): src/crew/plan.ts line 76, src/sonar.ts line 161, src/night-log.ts line 31. Rewrite with plain string functions or a linear expression.

Lines may have moved. Coverage of src stays above 90%. Run the type check and all tests. Do not commit.
