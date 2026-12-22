# Zamu

*Zamu* is Swahili for a shift. In Nairobi, the night guard's shift is a *zamu ya usiku*, and every guard keeps an Occurrence Book: one line for everything that happened.

Zamu is a night crew for your SonarQube backlog. While you sleep it takes the open issues one small ticket at a time, has each one fixed by [Tirion](https://github.com/tirioncode/tirion), Sonar's coding agent, and merges a fix into a separate branch only when your own checks pass and SonarQube's quality gate is green for that exact commit. In the morning you get one pull request to accept or refuse, and a page that starts with what needs you.

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=NguituiRyan_zamu&metric=alert_status)](https://sonarcloud.io/summary/overall?id=NguituiRyan_zamu)

## The crew

| Who | What it is | What it does |
| --- | --- | --- |
| **Scout** | [Omega](https://github.com/future-agi/omega) agent | Picks the issues that are safe to fix unattended, and in what order |
| **Fundi** (craftsperson) | Tirion, run by Omega as a supervised worker | Writes every code change |
| **Inspector** | Omega agent | Reads the diff, the checks and SonarQube's verdict |
| **Clerk** | Omega agent | Writes the opening lines of the morning report |

## One ticket

```mermaid
flowchart LR
  P[prepare<br>fresh branch] --> F[fix<br>Tirion]
  F --> C[check<br>scope, types, tests, commit]
  C --> S[submit<br>push, pull request]
  S --> G[gate<br>SonarQube]
  G -->|OK| I[inspect<br>Inspector]
  F -->|not done| L
  C -->|refused| L
  G -->|ERROR or no answer| L
  I --> L{land}
  L -->|all three agree| M[merged into night-shift]
  L -->|once| B[sent back with the reason]
  L -->|otherwise| K[parked for a person]
```

Each attempt is one Omega workflow. After every step its checkpoint is written to disk, so a crash costs at most the step that was running.

## What it never does

| Rule | Where it is enforced |
| --- | --- |
| It never writes to your default branch | `src/workspace.ts` refuses the push, `src/github.ts` refuses the merge |
| Nothing merges without passing checks, a green gate for that exact commit, and the Inspector's yes | `decide()` in `src/crew/ticket-workflow.ts` |
| A model can refuse a change that passed. It cannot approve one that failed | the same function: the gate comes first, and an answer that cannot be read counts as a no |
| No edits outside the ticket's files, no deleted tests, no config or lockfile changes, no `NOSONAR` | `src/guard.ts`, before anything is pushed |
| Finished work is never repeated | `src/ledger.ts` and the checkpoints |
| At your spending cap it starts no more tickets and makes no more model calls. It keeps watching SonarQube until the shift ends | `src/shift.ts` |
| It does not give up, or throw work away, when the model, SonarQube or GitHub stops answering. It waits and tries again | `src/refusal.ts`, `src/shift-refusal.ts` |

## Try it in two minutes, without any keys

You need Node 24 and git.

```sh
git clone https://github.com/NguituiRyan/zamu
cd zamu
npm ci
npm run plug-test
```

This starts a small night on your machine, kills the whole process in the middle of a ticket, starts it again and checks the result: same ticket, same step, nothing finished done twice. Tirion, SonarQube, GitHub and the model are stand-ins here, and the output says so. Everything else is the real program.

## Run it on your own repository

You need Node 24, git, the [GitHub CLI](https://cli.github.com) signed in, [Tirion](https://github.com/tirioncode/tirion), an Anthropic API key, and a SonarQube Cloud project for your repository (the Free plan is enough for a public one).

1. **SonarQube Cloud.** Create the project and make `night-shift` its main branch. The Free plan analyses pull requests only when they go into the main branch, so the night branch has to be it.
2. **Settings.** Copy `zamu.config.example.json` to `zamu.config.json` and fill in your repository, its install commands and its checks. Copy `.env.example` to `.env` and add your two keys.
3. **Night branch.**
   ```sh
   node src/cli.ts init-target          # shows what it would do
   node src/cli.ts init-target --yes    # creates the night branch and puts the gate workflow on it
   ```
   Then add the secret and the variable it names, so that the gate can run.
4. **Check.** `node src/cli.ts doctor` tries every tool and key and says what is missing.
5. **Go to bed.**
   ```sh
   node src/cli.ts start
   ```

If the computer crashes, run the same command again. It takes up the same night, the same ticket and the same step. `status` shows where the night is, `report` writes the morning report again.

### Missing tests

With `target.tests` in the settings the crew has a second chore. When the open issues are done it takes the files SonarQube shows as untested, one per ticket, and Tirion writes the tests. A ticket lands only when the coverage run shows that more lines of that file are really run. When Tirion thinks the code itself is wrong, it writes no test that blesses the bug: the ticket is parked with what it found.

```json
"tests": {
  "dir": "tests/night",
  "include": ["lib/**/*.ts", "app/**/*.ts"],
  "exclude": ["**/*.d.ts"],
  "minUncovered": 2,
  "maxLines": 250,
  "coverage": ["npx", "vitest", "run", "--coverage.enabled", "--coverage.reporter=lcov"],
  "example": "tests/example.test.ts"
}
```

This goes inside `target`. The order of `include` is the order of the work, so put the code that matters most first. The coverage command has to write `coverage/lcov.info`.

## How it was built

Zamu was written during the Night Shift hackathon, 22 and 23 December 2026.

- **Tirion** wrote the program: everything in `src/`, `test/` and `rehearsal/`. The prompts are in `docs/prompts/`, in order. When a check failed afterwards, Tirion got the check's output and tried again. Tirion ran on Claude Haiku 5.5.
- **SonarQube Cloud** checks every push. Its first analysis failed the quality gate; prompts `09a` and `09c` hold the findings, and Tirion fixed them. No finding was dismissed and no rule was changed.
- **Claude Code** (Claude Opus) planned the work, wrote the prompts, `docs/`, the CI workflow, the gate template and this README, reviewed Tirion's code, made a few small corrections in it by hand, ran the rehearsals and made the video.
- **Codex** (OpenAI) reviewed the code, reading only, before the night. It found eight problems. One was a missing settings file on this computer; Tirion fixed the other seven and wrote their tests from prompts `11a` to `11d`.
- The video's voice is Kokoro, a speech model running locally.

## Layout

| Path | What is in it |
| --- | --- |
| `src/shift*.ts` | The night: lock, plan, tickets, patrol, waiting, resume |
| `src/crew/` | The Omega agents and the workflow of one ticket |
| `src/tirion.ts` | Tirion as a worker under Omega's supervisor |
| `src/sonar.ts`, `src/github.ts`, `src/workspace.ts` | The outside world, each with its own refusals |
| `src/report*.ts` | The Occurrence Book |
| `rehearsal/` | The stand-ins for `npm run plug-test` |

## Limits

- One shift at a time on one computer. The computer has to stay awake.
- It has been run on TypeScript projects on Windows and tested on Linux. Other languages need their own check commands, and `src/guard.ts` knows the config files of JavaScript projects only.
- The Inspector is a small model. It is the last of three locks and not the strongest one: the checks and the quality gate come first, and a person still accepts the morning's pull request.

## Licence

MIT. Made by Ryan Nguitui Kamau, Strathmore University, Nairobi.
