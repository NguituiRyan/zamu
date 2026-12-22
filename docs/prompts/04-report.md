Read AGENTS.md, docs/BRIEF.md and the modules in src/. Now add the morning report, with test/report.test.ts, and use it in src/wire.ts in place of the stand-in writer.

In Kenya a night guard (askari) writes everything that happened on the shift in an "Occurrence Book", the OB: numbered entries, each with a time and one plain sentence. Zamu's morning report is an Occurrence Book.

src/report.ts: buildFacts({ ledger, events, sonarUrl }) computes every figure in code: start, end, hours on shift, longest stretch without a restart, tickets landed, parked and skipped, first-attempt success rate, issues and debt minutes before and after, dollars spent, restarts with the ticket and step they resumed from, and how many finished steps were repeated after a restart (count step events per ticket and attempt; it should be 0). writeReport({ facts, clerk, dir }) writes:

1. morning-report.md: the clerk's headline and opening, then "Needs you" first (the pull request from the night branch to accept, each parked ticket with its reason and link), then "What changed" (a table: ticket, file, rule, pull request, SonarQube result, cost), then "What went wrong" (every send_back, failed check, failed gate, restart and wait, in plain words; when there were none say so), then "The numbers", then the Occurrence Book entries.
2. morning-report.html: one self-contained page (inline CSS, no scripts, no external requests) made to look like a ruled ledger book: warm paper, blue rules, a red margin line, a serif for entries and a monospace for times and codes. Same order of sections. Every link opens the pull request or SonarQube page. Readable at 375 px wide with no sideways scrolling (tables become stacked rows), and in print. Escape every value. A small muted footer: "Written by the Zamu night crew" and "Built by Rytrix", the last linking to https://rytrix.co.ke with target="_blank" rel="noopener".

If the clerk's model call fails, or its text contains a number that is not in the facts, use a plain opening built in code instead.

Add "zamu report [night-id]" to the CLI, which rebuilds the report of a night from its files.

Tests: facts from a small fixture ledger and events (with one restart), a report with no failures, escaping of a hostile issue message, and the clerk fallback. Run the type check and all tests, and fix what fails. Do not commit.
