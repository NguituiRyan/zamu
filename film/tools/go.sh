#!/usr/bin/env bash
# Commit only the named paths and push them, safely when several helpers share this clone. Prints the runs it started.
# usage: film/tools/go.sh "message" path [path...]
set -e; cd "$(git rev-parse --show-toplevel)"; M="$1"; shift
until mkdir .git/film.lock 2>/dev/null; do sleep 1; done; trap 'rmdir .git/film.lock' EXIT
git add -- "$@" 2>/dev/null; git commit -qm "$M" -m "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>" -- "$@"
git push -q origin film 2>&1 | grep -v remote: || true; H=$(git rev-parse HEAD); sleep 6
gh run list --commit "$H" --json databaseId,workflowName --jq '.[]|"\(.databaseId) \(.workflowName)"'
