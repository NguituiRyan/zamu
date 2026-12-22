Read AGENTS.md and the files named below. SonarQube's first analyses of this repository failed the quality gate. Fix the cause of every finding. Do not suppress, exclude or mark anything.

- BUG S9383 src/cli.ts, the last statement: the promise of main() has no rejection handler.
- BUG S5850 src/guard.ts line 37: group the parts of the regular expression.
- VULNERABILITY S4036 src/exec.ts line 53: the program is looked up through PATH. Resolve the command to an absolute path once, from PATH entries that are absolute, and start that path; on Windows honour PATHEXT and keep the way npm and npx are started. A command that is not found gives a clear error.
  This also fixes a real failure from the first rehearsal: cmd.exe given "npm" in quotes without a folder makes npm.cmd look for npm-prefix.js in the current folder ("Cannot find module ...\\node_modules\\npm\\bin\\npm-prefix.js"). With the absolute path of npm.cmd it works. Add a test that really runs ["npm", "--version"] and ["npx", "--version"] through run() in a temporary folder.
- VULNERABILITY S8707 (a path from the command line reaches the file system): src/config.ts line 205, src/report.ts line 327, src/files.ts lines 20, 30, 33 and 44. Validate at the edge, in src/cli.ts, before any file is touched: resolve the --config path and refuse it unless it ends in .json and starts with the resolved current folder plus path.sep; refuse a night id unless it matches ^night-[0-9A-Za-z-]+$ and its resolved folder starts with the resolved runs folder plus path.sep. Build the path that is used from the checked, resolved value.
- CODE_SMELL S8786 (super-linear regular expressions): src/crew/plan.ts line 76, src/sonar.ts line 161, src/night-log.ts line 31, src/report.ts line 349. Rewrite with plain string functions or a linear expression.

Lines may have moved.

Work through the items in order. Write test/sonar-findings.test.ts last, once every item is done: it checks the behaviour that must not change (a refused --config path, a refused night id, a command that is not found, npm and npx starting) and that each rewritten expression still matches what it did. Coverage of src stays above 90%. Run the type check and all tests. Do not commit.
