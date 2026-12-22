# 11e: a file Windows holds for a moment must not end the night

Read AGENTS.md first. Small changes in src/files.ts and src/shift-tickets.ts, and tests. Nothing else in src.

The ledger is now saved after every step line, from onStep in workTicket (src/shift-tickets.ts). When Windows (a virus scanner, a backup) holds ledger.json longer than the 0.2 seconds renameWithRetry waits, that save rejects while the attempt is still running. Nobody handles the promise yet, so Node ends the whole program with an unhandled rejection, in the middle of an unattended night.

1. src/files.ts: renameWithRetry keeps trying for about ten seconds in total: growing pauses, none longer than one second. appendLine gets the same retry for the same error codes (EPERM, EBUSY). Any other error is thrown at once, as now.
2. src/shift-tickets.ts: a save of the spend that fails never ends an attempt or the night. It is caught, and one line goes to the log: "the cost so far could not be saved: <reason>; the next step saves it". A failed save must not stop the later saves in the chain.
3. The other promises kept in writes also get a handler at once, so a rejection cannot go unhandled while the attempt still runs. After the attempt they are awaited as before, and a night log that really cannot be written still ends the night with its error, as it does now.

Tests, with fakes and fake pauses, so none of them really waits:
- in test/files.test.ts: a rename that fails eight times with EPERM and then works; appendLine the same with EBUSY; the total of the pauses is between eight and twelve seconds before it gives up; ENOSPC is thrown at once. Correct the existing tests that count five attempts.
- in test/night-end.test.ts: the ledger's update rejects once during a step while runAttempt goes on for a few turns of the event loop. The attempt still lands, no unhandled rejection happens (listen to process.once('unhandledRejection') in the test and remove the listener afterwards), and the next step saves the cost.
- Repair "the spend is in the ledger on disk after a step, before the ticket ends" in test/night-end.test.ts: it passes even when saveSpend is taken out, because spentUsd() already says 0.25 when the ticket starts. Let spentUsd() be 0 at the start and 0.25 only once runAttempt has begun.
- in test/night-safety.test.ts, through wireShift with a fake exec that records the env of every command: with ANTHROPIC_API_KEY, SONAR_TOKEN and AWS_SECRET in env, a check command gets PATH and none of the three; a git or gh command gets PATH and AWS_SECRET but neither of Zamu's two keys. It must fail when targetExec or gitExec passes the whole environment on.
- in test/github.test.ts: createGitHub with a hide function: a secret in the title and body of a pull request, in a comment and in the morning pull request (a new one and an edited one) reaches no gh argument. It must fail when hide is not used.

Every test must fail if its fix is taken out. Before you finish, read this file again and tick off every point. Run the touched test files and the type check.
