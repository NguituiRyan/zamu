#!/usr/bin/env bash
# Wait for a run, print job results and times, then download artifacts that match a name.  Run it in the background.
# usage: film/tools/get.sh <run-id> '<artifact pattern>' <folder>
cd "$(git rev-parse --show-toplevel)"; I=$1
until [ "$(gh run view $I --json status --jq .status 2>/dev/null)" = completed ]; do sleep 15; done
gh run view $I --json conclusion,createdAt,updatedAt,jobs --jq '"\(.conclusion) \(((.updatedAt|fromdate)-(.createdAt|fromdate)))s total", (.jobs|group_by(.conclusion)[]|"\(.[0].conclusion): \(length) jobs, slowest \([.[]|(.completedAt|fromdate)-(.startedAt|fromdate)]|max)s")'
T="$3/.new-$I"; mkdir -p "$3"; for t in 1 2 3; do rm -rf "$T"; gh run download $I -p "$2" -D "$T" && break; sleep 5; done
for d in "$T"/*/; do cp -r "$d". "$3/"; done; rm -rf "$T"; find "$3" -newer "$0" -type f | head -40
