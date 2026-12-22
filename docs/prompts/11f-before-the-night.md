# 11f: one missing test

Read AGENTS.md first. Only one test, in test/github.test.ts. src stays as it is.

"secrets never reach gh": createGitHub with a fake exec and hide: (text) => text.split('sonar-456').join('[hidden]'). Put sonar-456 in the title and body of a new pull request, in a comment, and in the title and body of the morning pull request, once when none is open (gh pr create) and once when one is open (gh pr edit). No argument of any gh command holds sonar-456, and "[hidden]" is there in each case. Use the helpers that test/github.test.ts already has.

The test must fail when any one hide() call in src/github.ts is taken out. Run the file and the type check.
