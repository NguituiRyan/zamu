Read AGENTS.md, docs/BRIEF.md and docs/prompts/01-scaffold.md.

src/config.ts, src/ledger.ts and src/night-log.ts were written without that specification and do not match it: loadConfig must read zamu.config.json with all the fields listed there, the ledger must have the Ticket and Ledger types and the openLedger, createLedger, update, nextTicket and ticket functions listed there, and the night log must have write(who, text, data?), the padded who column, extra data in events.jsonl and the redaction of secrets.

Rewrite those three modules and their tests so they match prompt 01 exactly, field by field and name by name. Also export STEPS from src/ledger.ts, as it does now, because later modules use it. src/files.ts is fine: leave it. Remove anything the specification does not ask for.

Then run the type check and all the tests, and fix what fails. Do not end your turn before all of that is done.
