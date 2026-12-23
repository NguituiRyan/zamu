# Zamu

At ten in the evening on 22 December a coding agent said its work was done. The type check said it was not.

That night the agent said "done" 60 times. Zamu let 30 of those changes in. Eight of the others failed the type check or the tests, and would have been merged by a script that takes "done" for an answer.

**Zamu is a night crew for your SonarQube backlog.** While you sleep it takes the open issues one small ticket at a time, has each one fixed by [Tirion](https://github.com/tirioncode/tirion), Sonar's coding agent, and merges a fix into a separate branch only when your own checks pass and SonarQube's quality gate is green for that exact commit. In the morning you get one pull request to accept or refuse, and a page that tells you what needs you.

*Zamu* is Swahili for a shift. In Nairobi the night guard's shift is a *zamu ya usiku*, and the guard writes everything that happens in an Occurrence Book. Zamu keeps one too.

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=NguituiRyan_zamu&metric=alert_status)](https://sonarcloud.io/summary/overall?id=NguituiRyan_zamu)

**[Watch the film (2 minutes)](https://youtu.be/idAp6J_imkA)** · **[Read the morning report](https://angawatch.me/zamu/)** · [The full log of the night](runs/night-2026-12-22T16-49-00-299Z)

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
| It does not give up when the model, SonarQube or GitHub stops answering. It waits and tries again (one GitHub error got past this, see [what went wrong](#what-went-wrong)) | `src/refusal.ts`, `src/shift-refusal.ts` |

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

## The night in this repository

`runs/` holds the log of a real, unattended night: `night-shift.log` line by line, `events.jsonl` for machines, `ledger.json` with every ticket, and the morning report.

The code it worked on is [a public savings-group app](https://github.com/NguituiRyan/chamapot) from November, older than Zamu. Zamu had practised there before: pull requests 1 to 5 come from rehearsals, 6 and up from this night.

| | |
| --- | --- |
| Start | 22 December 2026, 19:48:45, Nairobi time |
| The plug | Pulled at 19:52:55, while Tirion was fixing the second ticket. Started again at 19:53:38 with the same command; the log says `picked up T-002 from step 2 of 7 (fix)` |
| Untouched | From 19:53:54 to 02:32:14: 6 hours 38 minutes |
| Tickets | 53 planned and tried: 3 open issues and 50 files without tests |
| Merged into `night-shift` | 30, of which 7 on the second try: 3 fixes and 27 test files |
| Left for a person | 23, each with its reason |
| Test coverage | 15.5% before, 37.2% after |
| Model cost | $1.12, with a cap of $5 |
| The morning's pull request | [Number 37](https://github.com/NguituiRyan/chamapot/pull/37), open. Zamu never merges it |

The list was done at 23:01. From then on Zamu looked at SonarQube every ten minutes and found nothing new. Those quiet hours are in the log as they were.

### What the locks were worth

Tirion ended 60 attempts with a finished change. This is what happened to them:

| | |
| --- | --- |
| Merged | 30 |
| Refused: longer than the 250 lines allowed | 17 |
| Refused: the tests failed | 6 |
| Refused: the type check failed | 2 |
| Refused: the promised lines were still not tested | 2 |
| Refused by the Inspector, after a green gate | 2 |
| Lost: GitHub failed while the pull request was being opened | 1 |

A refused change goes back once, with the reason. Tirion ran on a small, cheap model. The 17 long ones are not all its fault: see below.

### What went wrong

- **Zamu threw away six finished tests.** Tirion is asked to begin its answer with `FOUND:` when the code itself looks wrong. Six times it wrote `FOUND: none`. Zamu read that as a problem found and parked the ticket. Not fixed yet: this repository still holds the code exactly as it ran that night.
- **Zamu kept its length limit to itself.** Tests longer than 250 lines are refused, but the task given to Tirion never says so. It heard of the limit only when a test came back: 12 first tries were too long, and 5 second tries still were. Not fixed yet.
- **One finished test was lost to a GitHub error.** Zamu waits and tries again when GitHub is away, but it did not know this error (`Something went wrong while executing your query`). Not fixed yet either.
- **Of six problems Tirion reported in the app's code, one was wrong.** Three are real and small, two are comments that promise more than the code does. In the sixth, Tirion was sure that PayPal names a field `invoices`; PayPal's own specification says `items`. That is why a report is a ticket for a person and not a fix.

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
- SonarQube Cloud skips its coverage and duplication conditions when a change has fewer than 20 new lines. That was so for 2 of the night's 31 pull requests, numbers 6 and 7. The other conditions and the project's own checks still applied.
- The Inspector is a small model. It is the last of three locks and not the strongest one: the checks and the quality gate come first, and a person still accepts the morning's pull request.

## Licence

MIT. Made by Ryan Nguitui Kamau, Strathmore University, Nairobi.
