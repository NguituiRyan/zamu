This whole task is in docs/prompts/11b-before-the-night.md. Read AGENTS.md first, then this file. Read it again before you finish and check every point.

The same review found four more problems, and one point of 11a is still open. Fix these five, with small changes, and nothing else.

1. A command can hang the shift for ever. In src/exec.ts the result is only given when the child's pipes close. If a process that the command started survives the kill and keeps a pipe open, that never happens.
   - 10 seconds after the kill, or 10 seconds after the command itself has exited, give the result anyway: destroy the pipes, keep what was read, and let the child go (unref), so it does not keep Zamu alive. After a kill by timeout the result has timedOut true; after a normal exit it has the command's own exit code.
   - The normal case stays as it is: pipes that close at once give the result at once, with all the output.

2. The night branch may be the default branch. Then Zamu would merge straight into it.
   - ensure() in src/workspace.ts asks the remote for its default branch (git ls-remote --symref origin HEAD) and refuses when it is the night branch, or when the answer names no branch.
   - merge() in src/github.ts asks GitHub for the default branch (gh repo view <owner/name> --json defaultBranchRef) and refuses in the same two cases. One successful answer is kept for the rest of the run.

3. A crash in the last minute loses the morning. finishNight in src/shift.ts saves finishedAt first and then reads SonarQube, opens the pull request and writes the report. After a crash in between, openNight in src/shift-night.ts skips that night.
   - Add closedAt to the ledger, saved after the report is written. A night with finishedAt and without closedAt is taken up again: it plans nothing, works on no ticket, keeps its finishedAt, and only does the closing steps again. The open morning pull request is reused, as today.

4. Money can go missing. When the process dies after Tirion's paid work and before the ticket is booked, the ledger never hears of that cost and the cap counts too little.
   - Save costUsd and sessionCosts in the ledger after every step line of an attempt (onStep in src/shift-tickets.ts), so at most the call that was running is lost.
   - When capReachedAt is set, the report is written without the Clerk's model call, with the plain opening it already has for a refused model.

5. Still open from 11a: an issue ticket may change only its own file. You took this rule out because two tests in test/guard.test.ts ("does not treat ordinary source files as config" and "allows a test file that adds more lines") let an issue ticket change more files. Those tests describe the old behaviour, and the owner has decided against it: the README promises "no edits outside the ticket's files". So:
   - checkScope gives every path of an issue ticket that is not the ticket's file the reason "<path> is outside the ticket's file <file>", next to the reasons it already gives.
   - Change the tests in test/guard.test.ts to the new rule, also those that compare exact lists of reasons. Keep what each of them checks: use a ticket whose own file is the file in question.
   - LIMITS in src/tirion.ts says: change only the ticket's file, no other file.

Tests: test/night-end.test.ts, at least one test per point, each of which fails on today's code. For point 1 use a real child process that starts a detached grandchild which keeps the output pipe open and outlives the kill; the test ends that grandchild itself. For point 3: stop right after finishedAt is saved, start again, and find one report, one morning pull request and the same finishedAt.

Also write the tests that 11a asked for and that are still missing in test/night-safety.test.ts: a whole shift with fakes in which the Scout is refused for the entire shift ends on time, with a report and without a ticket; with three batches where the second is refused once, the first is asked exactly once; a secret in the error text of a failed check reaches neither the ledger nor a gh argument; and a new file that a check creates is not in the commit (this one needs no push, so it runs inside the sandbox).

Keep the other tests true to the new behaviour, also the stand-ins in rehearsal/ (their gh must answer repo view). Run the type check and the tests you touched. Do not run test/plug.test.ts. Do not commit.
