This whole task is in docs/prompts/11a-before-the-night.md. Read AGENTS.md first, then this file. Read it again before you finish and check every point.

A code review before the six-hour night found three real problems. Fix these three, with small changes, and nothing else.

1. The Scout's wait has no end. In src/shift-plan.ts, plan() catches a refused Scout call, waits five minutes and starts the whole planning again. It only looks at stopping(run). If the model refuses all night, the shift never ends and writes no report, and batches that were already answered are paid again.
   - Put the retry around one Scout call (one batch) instead of around the whole plan, so an answered batch is never asked again.
   - Before every Scout call and after every wait, stop asking when stopping(run), ended(run) or capReached(run) is true. Planning then ends without tickets, nothing is marked as seen, and the shift's own loop handles the end or the cap. The tests tickets need no model, so they are still planned when only the cap was reached or the Scout was refused.
   - waitForRefusal in src/shift-refusal.ts never sleeps longer than the time left in the shift. This also holds for the Inspector's and Tirion's waits.

2. Keys can leak. The target's install, check and coverage commands run code from the target, also tests a model has just written, and they inherit Zamu's whole environment with ANTHROPIC_API_KEY and SONAR_TOKEN in it. Their last lines of output become the reason of a ticket, and that reason goes into public pull request comments, the morning pull request and runs/ledger.json.
   - Give install, checks and coverage an explicit list of allowed variables, matched without regard to case on Windows, as inheritedEnv in src/tirion.ts does: what node, npm, npx, git and OpenSSL need to run (PATH, PATHEXT, SystemRoot, windir, ComSpec, TEMP, TMP, TMPDIR, HOME, USERPROFILE, HOMEDRIVE, HOMEPATH, APPDATA, LOCALAPPDATA, ProgramFiles, ProgramFiles(x86), ProgramData, USERNAME, USER, SHELL, LANG, LC_ALL, TZ, CI, NUMBER_OF_PROCESSORS, PROCESSOR_ARCHITECTURE, OS). Nothing else.
   - git and gh get Zamu's environment without ANTHROPIC_API_KEY and SONAR_TOKEN, also where src/workspace.ts builds its own env for the commit.
   - Replace the known secrets with [hidden] in the stdout and stderr of every command, in one place in src/wire.ts, before any reason is built, and once more in every title, body and comment that src/github.ts sends. Use one shared function for this and for src/night-log.ts.

3. Files nobody checked can be committed. In src/crew/ticket-workflow.ts the guard sees the changes before the checks run, and then src/workspace.ts commits with git add -A.
   - An issue ticket may change only its own file. src/guard.ts names every other path as a reason. Say the same in Tirion's task text in src/tirion.ts.
   - Pass target.tests.maxLines to checkScope as testMaxLines. Today it is never passed, so the limit does nothing.
   - commit() takes the checked paths and stages only those. After the checks and before the commit, read the changes and the diff again. If a checked file differs from what the guard saw, the step fails with a plain reason. New files that the checks left behind are not committed and do not fail the ticket.

Tests: test/night-safety.test.ts, one test per point above, each of which fails on today's code. For point 1: a whole shift with fakes in which the Scout is refused for the entire shift ends on time, with a report and without a ticket; and with three batches where the second is refused once, the first is asked exactly once. For point 2: a check command that prints process.env.ANTHROPIC_API_KEY prints nothing useful, and a secret in an error text reaches neither the ledger nor a gh argument. For point 3: a file that a check creates is not in the commit.

Keep the other tests true to the new behaviour, also the stand-ins in rehearsal/. Run the type check and the tests you touched. Do not run test/plug.test.ts. Do not commit.
