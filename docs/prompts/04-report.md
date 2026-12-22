Read AGENTS.md, docs/BRIEF.md and the modules in src/. Now add the morning report, with test/report.test.ts, and use it in src/wire.ts in place of the stand-in writer.

In Kenya a night guard (askari) writes everything that happened on the shift in an "Occurrence Book", the OB: numbered entries, each with a time and one plain sentence. Zamu's morning report is an Occurrence Book.

src/report.ts: buildFacts({ ledger, events, sonarUrl }) computes every figure in code: start, end, hours on shift, longest stretch without a restart, tickets landed, parked and skipped, first-attempt success rate, issues and debt minutes before and after, dollars spent, restarts with the ticket and step they resumed from, and how many finished steps were repeated after a restart (count step events per ticket and attempt; it should be 0). writeReport({ facts, clerk, dir }) writes:

1. morning-report.md: the clerk's headline and opening, then "Needs you" first (the pull request from the night branch to accept, each parked ticket with its reason and link), then "What changed" (a table: ticket, file, rule, pull request, SonarQube result, cost), then "What went wrong" (every send_back, failed check, failed gate, restart and wait, in plain words; when there were none say so), then "The numbers", then the Occurrence Book entries.
2. morning-report.html: one self-contained page (inline CSS, no scripts, no external requests) made to look like a ruled ledger book: warm paper, blue rules, a red margin line, a serif for entries and a monospace for times and codes. Same order of sections. The details that make it a real Occurrence Book:
   - Head of the page: "OCCURRENCE BOOK" in letterspaced capitals, then station (the repository), shift (date, from, to) and "on duty: Scout, Fundi, Inspector, Clerk". Under it, first of all, the clerk's headline in large serif and the opening lines.
   - Entries are a table with the columns of the real book: OB No., Time, Occurrence, Remarks. The number is written the way Kenyan police write it: "14/22/12/2026" is entry 14 of 22 December 2026. Only entries a person cares about go in (tickets started, sent back, landed, parked, restarts, waits, shift start and end); the full log stays in night-shift.log.
   - Paper #f4eedc, blue-black ink #1f2a44, rules #a9bfd6 every 32 px with a line-height of 32 px so the text sits on them (repeating-linear-gradient), a red margin line #c8453b after the time column. Landed is marked with a small green rubber stamp (#2e6b4f border, slightly rotated), parked with a red one (#b23a2e). Georgia for entries, ui-monospace for numbers, times, rules and file names. No shadows, no rounded cards.
   - One hero row of four figures from the facts, plainly set in the ink colour: hours on shift, tickets landed, minutes of debt removed, dollars spent. Every link opens the pull request or SonarQube page. Readable at 375 px wide with no sideways scrolling (tables become stacked rows), and in print. Escape every value. A small muted footer: "Written by the Zamu night crew" and "Built by Rytrix", the last linking to https://rytrix.co.ke with target="_blank" rel="noopener".

If the clerk's model call fails, or its text contains a number that is not in the facts, use a plain opening built in code instead.

Add "zamu report [night-id]" to the CLI, which rebuilds the report of a night from its files.

Tests: facts from a small fixture ledger and events (with one restart), a report with no failures, escaping of a hostile issue message, and the clerk fallback. Run the type check and all tests, and fix what fails. Do not commit.
