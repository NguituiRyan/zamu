# 11h: a failed patrol is not a refusing model

Read AGENTS.md first. One line in src/report.ts and one test.

src/shift-patrol.ts logs "patrol failed; trying again in 10 minutes: <reason>" when SonarQube or the network fails. REFUSING in src/report.ts matches that line too, so after one failed patrol the morning report would say "The model was still refusing calls when the shift ended, after 0 minutes of waiting", which is false.

Only two lines are about the model (src/shift-refusal.ts): "<reason>; trying again in 5 minutes", where the minutes are the end of the line, and "still failing after 30 minutes: <reason>" at the start of the line. Make REFUSING match those two and nothing else. The failed patrol stays in the list of waits.

Test in test/report.test.ts: a night with "patrol failed; trying again in 10 minutes: fetch failed" and nothing else says "Waited: patrol failed" and does not say that the model was refusing. It must fail with the old pattern.

Change nothing else in src. Run test/report.test.ts and the type check.
