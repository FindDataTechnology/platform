#!/bin/bash
# Criterion: a pool round that launched lanes MUST produce admits.
# Measured 2026-12-14 04:41-04:47 (finddata-39): three consecutive doubao rounds
# logged "6 launches, free=6" while EVERY admit was refused (doubao hourly
# window full) — each lane spawned, got rejected, exited: 50% of ticks wasted.
# The signature compares each launch round against the ledger's claim events in
# the SAME window: launches > 0 but zero task.claimed events = idle spin.
set -u
LOG=${TIDE_DRIVE_LOG:-/tmp/tide-drive.log}
DB=${TIDE_DB:-$HOME/.facet/tide.db}
[ -f "$LOG" ] || { echo "no drive log — cannot judge (not a pass)"; exit 1; }
now_ms=$(( $(date +%s) * 1000 ))
spins=0; judged=0
# Walk the last 6 pool round headers (launch counts), newest first
while IFS= read -r line; do
  n=$(echo "$line" | sed -E 's/.*: ([0-9]+) launch.*/\1/')
  [ "$n" = "0" ] && continue
  judged=$((judged+1))
  # claim events in the last 15 minutes (the pump is 15s/tick; a round's lanes
  # claim within seconds — 15min is a conservative upper window that still
  # separates "one healthy round" from "three dead ones")
  claims=$(sqlite3 "$DB" "SELECT COUNT(*) FROM task_events WHERE kind IN ('task.claimed','task.transition') AND at > $((now_ms - 900000)) AND (kind='task.claimed' OR detail LIKE '%\"to\":\"running\"%');" 2>/dev/null || echo 0)
  total_launch=$(echo "$line" | sed -E 's/.*: ([0-9]+) launch.*/\1/')
  if [ "${claims:-0}" = "0" ] && [ "$total_launch" -gt 0 ]; then spins=$((spins+1)); fi
  [ "$judged" -ge 3 ] && break
done < <(grep -E "^tide drive: [0-9]+ launch" "$LOG" | tail -6 | tac)
if [ "$judged" = "0" ]; then echo "no launch rounds to judge"; exit 0; fi
if [ "$spins" -ge 2 ]; then
  echo "idle-spin: $spins of last $judged launch rounds produced ZERO claims (lanes spawn→reject→exit)"
  exit 1
fi
echo "no idle-spin (judged $judged launch rounds, spins=$spins)"
exit 0
