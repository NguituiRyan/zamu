# 11g: the report must not say that nothing went wrong when the model was gone all night

Read AGENTS.md first. Two small faults, seen in a rehearsal in which the model refused every call from 19:26 to the end of the shift at 19:38.

1. The morning report said "Nothing went wrong: no send-backs, failed checks, failed gates, restarts or waits." The log had the line "Model provider ... failed: 429 {...}; trying again in 5 minutes", but WAIT in src/report.ts knows only the line that comes when the model answers again, and it never did.
   - A log line with "trying again in <n> minutes" or "still failing after <n> minutes" is a wait too, in "What went wrong" and in the Occurrence Book, in both the Markdown and the HTML report.
   - When the shift ended while the model was still refusing (a "trying again" line with no later "answers again" line), "What went wrong" says so in one sentence: "The model was still refusing calls when the shift ended, after <n> minutes of waiting." The minutes come from ledger.refusals.minutes.
   - The provider's JSON in such a line is of no use to a reader: in the report, cut the reason before the first "{" and trim it. The log keeps the full line.
2. A night on which nothing landed edited the open morning pull request of an earlier night and replaced its list with "Landed: none". When no ticket landed tonight and a morning pull request is already open, leave its title and body as they are and return it, so that the report still links to it. When none is open, behave as now.

Tests in test/report.test.ts and test/github.test.ts (or where the morning pull request is tested now), with real log lines from above. Each must fail without its fix. Change nothing else in src.

Before you finish, read this file again and tick off every point. Run the touched test files and the type check.
