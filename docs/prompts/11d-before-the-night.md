# 11d: the four tests that are still missing

Read AGENTS.md first. Only tests, in test/night-safety.test.ts. src stays as it is.

Read these before you write, and nothing more than you need: test/shift.test.ts (harness(), issue(), nightLedger(), and the two refusal tests), test/scout-wait.test.ts (how a refused Scout call is made), test/ticket-workflow.test.ts (its fakes, for the check step), src/shift-plan.ts, src/crew/plan.ts (SCOUT_BATCH) and checkTool in src/crew/ticket-workflow.ts. Move a helper you need to test/helpers/ instead of copying it, and import it from both places.

Write them one at a time: write one, run it, go on to the next.

1. "a scout refused all night ends the shift on time": a whole runShift with fakes in which every Scout call throws a 429 refusal. It ends (finished is true), the fake clock is at most one minute past endsAt, the report was written once, there is no ticket, and seenKeys does not hold the issues.
2. "an answered batch is never asked again": more than 50 groups, so three batches; the second batch is refused once. The first batch is asked exactly once, the second exactly twice, the third exactly once, and every group is in the plan.
3. "a secret in a failed check reaches no ledger, log or gh call": a check command that fails and prints the value of SONAR_TOKEN in stdout and stderr. Use wireShift with a fake exec that records every command, or redactingExec around that fake together with the real check step, night log and createGitHub. The value is in no ledger field, no log line and no gh argument; "[hidden]" is.
4. "only what was checked is committed": (a) a check that creates a new file while it runs: commit is called with the ticket's path only; (b) a check that changes the ticket's file while it runs: the step fails with "a checked file changed while the checks ran" and commit is never called.

Every test must fail if its fix is taken out of src; name that line in your last message. If a test shows a real fault in src, do not change src: leave the test failing and explain the fault in your last message.

You are finished when all four are in the file and pass, and the type check passes. Before you finish, read this file again and tick off 1 to 4.
