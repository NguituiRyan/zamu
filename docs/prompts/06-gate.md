Read AGENTS.md, docs/BRIEF.md and the project. .github/workflows/quality.yml, sonar-project.properties and templates/zamu-gate.yml already exist: do not change them, except that sonar.tests gains ",rehearsal" now that the folder exists.

1. "zamu init-target" in src/init-target.ts, wired into src/cli.ts: prepares a target repository for its first night, through the gh command line and never with a clone.
   - Without --yes it only prints what it will do.
   - With --yes: creates the night branch from the head of the default branch (an existing night branch is kept), then puts two files on the night branch only: .github/workflows/zamu-gate.yml from templates/zamu-gate.yml, with the branch name replaced when the config names another one, and sonar-project.properties. That file is taken from --sonar-properties <path> when given; otherwise it is made from the config: project key, sources ".", exclusions node_modules only. A file that is already there with the same text is left alone.
   - It refuses when the night branch is the default branch, and it never writes to the default branch.
   - It then prints what is left for a person: "gh secret set SONAR_TOKEN --repo owner/name" and "gh variable set SONAR_ORG --repo owner/name".
2. zamu.config.example.json with every key and its default, for a target called "your-name/your-repo". A test loads it with loadConfig so it can never go stale.
3. Line coverage of src stays above 90% in "npm run coverage". Add tests for what matters and is not covered, src/files.ts first (its retry when Windows holds a file open).

Tests use a fake exec. Run the type check and all tests. Do not commit.
