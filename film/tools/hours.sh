#!/usr/bin/env bash
# Runner-hours this film has used so far (limit: 10, retries included). Finished runs are remembered in dl/hours.tsv.   usage: film/tools/hours.sh
cd "$(git rev-parse --show-toplevel)"; mkdir -p dl; L=dl/hours.tsv; touch "$L"
R=$(git remote get-url origin | sed -E 's#.*github.com[:/]##; s#\.git$##')
timeout 40 gh run list --branch film -L 100 --json databaseId,status,startedAt,updatedAt,conclusion --jq '.[]|"\(.databaseId) \(.status) \(((.updatedAt|fromdate)-(.startedAt|fromdate)))"' > dl/runs.txt
while read -r id st secs; do
  grep -q "^$id	" "$L" && continue
  if [ "$secs" -lt 2 ] && [ "$st" = completed ]; then printf '%s\t0\n' "$id" >> "$L"; continue; fi
  s=$(timeout 25 gh api "repos/$R/actions/runs/$id/jobs?filter=all&per_page=100" --jq '[.jobs[]|select(.completed_at!=null and .started_at!=null)|((.completed_at|fromdate)-(.started_at|fromdate))]|add // 0' </dev/null) || { echo "run $id: no answer, run this again"; continue; }
  if [ "$st" = completed ]; then printf '%s\t%s\n' "$id" "$s" >> "$L"; else echo "run $id still going: $s s so far"; fi
done < dl/runs.txt
awk '{s+=$2}END{printf "%.2f runner-hours in %d finished runs\n",s/3600,NR}' "$L"
