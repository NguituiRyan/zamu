# Working on Zamu

Read `docs/BRIEF.md` first: it is the plan, and its rules win over convenience.

- Dependencies are already installed. Do not run `npm install`, `npm view` or `npx` for new packages. If one is really missing, say so in your answer.
- On Windows call `npm.cmd`, not `npm`: PowerShell blocks the `npm.ps1` shim.
- The machine is busy. Run one command at a time. While working, test one file with `node --test test/<name>.test.ts`; run `npm.cmd run typecheck` and the whole suite once, at the end.
- The task is finished only when every file it names exists, the type check passes and the tests pass. Do not stop after the setup, and do not leave stubs or TODOs.
- Omega's type declarations are in `node_modules/@future-agi/*/dist`. Read them before using an API; do not guess.
- Tests make no network calls and use no keys. Temporary folders come from `mkdtemp` and are removed afterwards.
- Do not commit.
- Your own shell runs in a sandbox. On Windows it refuses `taskkill`, so killing a process tree must fall back to `child.kill()` when `taskkill` exits with anything but 0. If a test hangs, stop it after a minute and look for the cause instead of waiting. Use `node --test --test-timeout=30000 <file>`.
- The sandbox also refuses git transport (`push`, `fetch`, `clone`, `ls-remote`), even to a local folder. Tests that use a local bare repository are right to have, but they can only run outside: check them by reading, run everything else, and say so in your answer. They are run for you after your turn, and any failure comes back to you.

## Tests in the sandbox

`test/plug.test.ts` and the tests that push to a local bare repository cannot pass inside the sandbox, because it refuses git transport. Do not run `test/plug.test.ts`, do not repeat a test that failed for this reason, and do not look for a way around it. Run the type check and the test files that cover what you changed: `node --test test/<file>.test.ts`. After your turn the whole suite runs outside the sandbox, and a failure comes back to you with its output.
