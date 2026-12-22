# 11c: tests that prove the last fixes, and one SonarQube finding

Read AGENTS.md first. The fixes of 11a and 11b are in, but several of the tests those two briefs asked for were not written. This brief is almost only tests.

A. One finding fails the quality gate: typescript:S2871, src/workspace.ts, in snapshot(): sort() needs a compare function. Use localeCompare. In src/tirion.ts, indent the lines of the array in issueLimits() correctly.

B. In test/night-safety.test.ts, with fakes, no network and no push:
1. A whole shift in which the Scout is refused (an error with 429) from start to end: the shift ends on time (the fake clock is not past endsAt by more than one minute), writes a report, has no ticket, and seenKeys does not hold the issues, so the next night plans them.
2. More than two batches of groups (SCOUT_BATCH is 25), the second one refused once: the first batch is asked exactly once, the second exactly twice, and every group ends in the plan.
3. A check command that fails and prints a known secret in stdout and stderr: the secret is in no ledger field, no log line and no argument given to gh. Build it through wireShift or redactingExec with a fake exec, so the real path is tested.
4. A check that creates a new file while it runs: the commit holds the ticket's file only. A check that changes the ticket's file while it runs: the step fails with "a checked file changed while the checks ran" and commit is not called.

C. In test/night-end.test.ts:
5. A command that runs past its timeoutMs while a detached grandchild holds the pipe: the result has timedOut true and comes within timeoutMs plus about twelve seconds. End the grandchild in a finally block, as the test above it does.
6. workspace.ensure() rejects when the remote's default branch is the night branch, and github.merge() rejects in the same case without ever running "gh pr merge". Use a fake exec, so both run inside the sandbox.
7. The spend is in the ledger on disk after a step line, before the ticket has ended.
8. With capReachedAt in the ledger, the report is written without a model call; without it, the Clerk is called once.

Every test must fail if its fix is taken out. Check that in your head for each one, and say in your last message which line of src each test guards. Reuse the helpers that exist in test/; if the same helper would be written a third time, move it to a shared file in test/.

If a test shows a real fault in src, fix it with the smallest change and name it in your last message. Change nothing else in src.

Before you finish, read this file again and tick off 1 to 8 one by one. Run the two test files, test/workspace.test.ts is allowed to fail inside the sandbox (git push), and the type check.
