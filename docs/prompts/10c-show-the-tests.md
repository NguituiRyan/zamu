This whole task is in docs/prompts/10c-show-the-tests.md. Open that file again whenever you are unsure what is left. Read AGENTS.md first.

"tests" tickets now run and prove their new coverage (ticket.untested, src/covered.ts). Two parts of the program still treat them like issue tickets. Each change needs a test.

1. The Inspector (src/crew/agents.ts and where ticket-workflow.ts asks it): for a tests ticket it also gets the kind, the source file's text cut at 20,000 characters, and the numbers of ticket.untested. Its instructions for that kind: approve when the tests would fail if the code were wrong; send back when an expected value is copied from the implementation instead of reasoned, when an assertion passes whatever the code does, or when a mock replaces the very thing under test. For issue tickets nothing changes.

2. The report (src/report.ts, src/report-text.ts, src/report-html.ts) and the morning pull request (src/morning.ts): a landed tests ticket reads "+9 lines tested in lib/x.ts" instead of a rule. The figures gain "lines newly tested", the sum of ticket.untested.covered over landed tests tickets, and coverage in percent at the start and now, taken from sonar.totals() (add coverage to the ledger's baseline and latest, optional, because old ledgers do not have it). In the HTML's top row the third figure is lines newly tested when there are such tickets, otherwise minutes of debt removed. The title of the morning pull request counts both, such as "Night shift 2026-12-22: 4 fixes, 31 test files". A ticket parked with FOUND is listed first under "Needs you", with its text.

3. SonarQube found typescript:S8786 in src/untested.ts, testFileFor: the regular expression that strips the slashes at the end of the folder name can backtrack. Strip them without a regular expression. Also add the config tests that are missing for target.tests in src/config.ts: every key present, the defaults, an unknown key, and a value of the wrong type.

4. checkTirion in src/tirion.ts deletes its temporary folder in a finally block. On Windows, Tirion's own helper can still hold a file there for a moment (EBUSY on tirion-home/crash-inbox), the delete throws, and the whole check fails, so the night does not start although Tirion answered. The cleanup must never decide the result: retry it a few times, then leave the folder behind. Test it with a cleanup that always fails.

5. samePath in src/covered.ts also accepts a report path that is shorter than the source file. A root file data.ts in the report would then count for lib/data.ts. Accept only an equal path, or a report path that ends with / and the whole source path.

6. In a rehearsal on a busy laptop, "npm ci" in the working copy took longer than 10 minutes, and the night ended before it began: src/wire.ts runs the target's install commands with git's time limit (GIT_TIMEOUT_MS). Give installs their own limit of 45 minutes. When an install fails or times out, "zamu start" tries it once more before it gives up, and says so in one plain line.

test/tests-report.test.ts comes last: one ledger with a landed issue, a landed tests ticket and a FOUND ticket, checked in the text, the HTML and the pull request body. Run the type check and the fast tests. Do not run test/plug.test.ts. Do not commit.
