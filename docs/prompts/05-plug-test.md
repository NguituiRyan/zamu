Read AGENTS.md, docs/BRIEF.md and the modules in src/. A judge will want to pull the plug on this program without any accounts or keys. Add a rehearsal they can run in under two minutes.

1. rehearsal/: a stand-in target (a small TypeScript library of about six files with real, simple smells and passing node:test tests, stored in one data file, rehearsal/target.json, as path to list of lines, and written out to a temporary folder at the start), a stand-in Tirion (rehearsal/fake-tirion.mjs, which accepts the same flags the Fundi passes, takes a few seconds, applies a canned edit for the ticket's file and writes a result file of the same shape), and in-process stand-ins for SonarQube and GitHub that keep their state in a folder on disk and append every call to calls.jsonl, so calls can be counted across restarts. git is real: a local bare repository plays the part of GitHub. The Omega workflow, ledger, checkpoints, log and report are the real ones, with a scripted model provider.

2. rehearsal/pull-the-plug.ts, run by "npm run plug-test": starts "node rehearsal/run.ts" as a child process, waits until a ticket is in the middle of its fix step, kills the whole process tree with SIGKILL, prints what is saved on disk at that moment, starts it again, waits for it to finish, and then proves from calls.jsonl and events.jsonl that: no finished step ran again, each ticket has exactly one pull request and at most one merge, the interrupted ticket went on from its saved step, and every ticket is finished. Print a short table of the evidence and exit 1 if any of it is false. Say clearly in its output that Tirion, SonarQube, GitHub and the model are stand-ins in this rehearsal and that everything else is the real program.
   "npm run rehearsal" runs the same night without killing it, so a person can close the window themselves and start it again.

3. Test it: test/plug.test.ts runs the plug test end to end.

It must work on Windows, macOS and Linux. Run the type check, all the tests and npm run plug-test, and fix what fails. Do not commit.

The stand-in Tirion writes the same result file as the real one: {"outcome":{"status":"completed"},"final_text":"...","usage":{"session":{"estimated_usd_micros":0}}}, not a top-level status.
