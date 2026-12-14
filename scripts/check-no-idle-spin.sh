#!/bin/bash
# Criterion: a LAUNCH round must produce admits IN ITS OWN HARNESS.
# Measured 2026-12-14 04:41-04:47 (finddata-39): doubao rounds logged
# "6 launches, free=6" while every admit was refused (doubao hourly window
# full) — lanes spawned, rejected, exited: ~50% of ticks wasted. Rounds
# alternate claude/doubao, so judging "any claims" lets a claude round's
# admits mask a doubao round's spin (finddata-39 review #1). The signal must
# be PER HARNESS: a harness whose latest launch round produced zero
# session_budget rows for itself is spinning.
set -u
LOG=${TIDE_DRIVE_LOG:-/tmp/tide-drive.log}
DB=${TIDE_DB:-$HOME/.facet/tide.db}
WINDOW_MS=${IDLE_SPIN_WINDOW_MS:-1800000}   # 30min: covers several 15s pump ticks
[ -f "$LOG" ] || { echo "no drive log — cannot judge (not a pass)"; exit 1; }
now_ms=$(( $(date +%s) * 1000 ))
spinning=""; judged=0
for H in doubao claude; do
  # Did this harness have a launch round recently? (last occurrence in log tail)
  launch=$(grep -E "^tide drive: [0-9]+ launch" "$LOG" | grep "harness=$H" | tail -1)
  [ -z "$launch" ] && continue
  n=$(echo "$launch" | sed -E 's/.*: ([0-9]+) launch.*/\1/')
  [ "$n" = "0" ] && continue
  judged=$((judged+1))
  # Its own admits in the window — the ledger's session_budget.agent is the
  # only per-harness spent-budget record (refusals write no row).
  got=$(sqlite3 "$DB" "SELECT COUNT(*) FROM session_budget WHERE agent='$H' AND opened_at > $((now_ms - WINDOW_MS));" 2>/dev/null || echo 0)
  if [ "${got:-0}" = "0" ]; then spinning="$spinning $H"; fi
done
if [ "$judged" = "0" ]; then echo "no launch rounds to judge"; exit 0; fi
if [ -n "$spinning" ]; then
  echo "idle-spin:$spinning — launch rounds in the last 30min opened ZERO sessions for that harness (spawn→reject→exit)"
  exit 1
fi
echo "no idle-spin (judged $judged harness launch rounds)"
exit 0
