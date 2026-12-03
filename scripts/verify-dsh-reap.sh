#!/usr/bin/env bash
# Verify dsh generation reaping + deferred-tier registration on the new image.
#
# NO LLM ROUND REQUIRED: an mcp-tier restart happens on cell BOOT, which any
# authenticated page load triggers (opening /chat wakes a cell).
#
# Leak judgement is done in /proc INSIDE the pod (accurate), not by grepping the
# "N other dsh process(es) alive" log line: that line is container-wide, so one
# cell's bridge flags ANOTHER cell's live dsh (cross-cell false positive,
# 2026-12-04). A real leak = an orphaned dsh (ppid==1) or >1 dsh under the same
# server.js.
#
# Unregistered judgement uses the post-deferred recheck line `[wake]
# unregistered_after_tier=N` (emitted after the mcp-tier restart). If that line
# does not exist on the image yet, this reports NOT_EXERCISED for part 2 rather
# than guessing from the pre-deferred `unregistered_mcp=` line, which counts the
# not-yet-written deferred tier and is expected to be >0.
#
# Usage:   CTX=cheap verify-dsh-reap.sh <platform-pod> [namespace]
# Exit:    0 = a restart observed AND no real leak AND unregistered_after_tier=0
#          2 = not exercised yet (no restart, or post-tier line absent)
#          1 = regression
set -uo pipefail
POD=${1:?usage: verify-dsh-reap.sh <platform-pod> [namespace]}
NS=${2:-fd-prod}
CTX=${CTX:-cheap}

# 1) Real leaks, from /proc inside the pod.
PROC=$(kubectl --context "$CTX" -n "$NS" exec "$POD" -c platform -- node --input-type=module -e '
import { readdirSync, readFileSync } from "node:fs";
const dsh=[]; let srv=0;
for (const e of readdirSync("/proc")) { if(!/^\d+$/.test(e)) continue;
  let cmd=""; try{cmd=readFileSync(`/proc/${e}/cmdline`,"utf8").replace(/\0/g," ");}catch{continue;}
  let ppid=""; try{const st=readFileSync(`/proc/${e}/stat`,"utf8"); ppid=st.slice(st.lastIndexOf(") ")+2).split(" ")[1];}catch{}
  if(/dsh\/lib\/bin\.js/.test(cmd)) dsh.push(ppid);
  else if(/\/app\/server\.js/.test(cmd)) srv++;
}
const per={}; for(const p of dsh) per[p]=(per[p]||0)+1;
const orphans=dsh.filter(p=>p==="1").length;
const dup=Object.values(per).filter(n=>n>1).length;
console.log(JSON.stringify({cells:srv,dsh:dsh.length,orphans,parentsWithMoreThanOneDsh:dup}));
' 2>/dev/null)
echo "proc: ${PROC:-<exec failed>}"

# 2) After-tier registration + restart observed, from logs.
L=$(kubectl --context "$CTX" -n "$NS" logs "$POD" -c platform 2>/dev/null || true)
[ -n "$L" ] || { echo "NO_LOGS: pod $POD not readable"; exit 2; }
restarts=$(printf '%s\n' "$L" | grep -c '\[mcp-tier\] deferred .*child restarted')
after_lines=$(printf '%s\n' "$L" | grep -o 'unregistered_after_tier=[0-9]*' | sort -u | tr '\n' ' ')
after_bad=$(printf '%s\n' "$L" | grep -o 'unregistered_after_tier=[0-9]*' | awk -F= '$2>0{n++} END{print n+0}')
echo "restarts=$restarts unregistered_after_tier lines: ${after_lines:-none}"

# Leak verdict from proc.
leaks=0
case "$PROC" in
  *'"orphans":0'*'"parentsWithMoreThanOneDsh":0'*) leaks=0 ;;
  '{'*) leaks=1 ;;
esac

if [ "$restarts" -eq 0 ]; then
  echo "NOT_EXERCISED: no mcp-tier restart yet -> open /chat once (page load wakes a cell, no model turn), rerun."
  exit 2
fi
if [ "$leaks" -ne 0 ]; then
  echo "REGRESSION: real dsh leak present (orphan or >1 dsh per cell). proc=$PROC"; exit 1
fi
if [ -z "$after_lines" ]; then
  echo "PARTIAL: no real leak, but no unregistered_after_tier line on this image -> cannot judge registration. Add the post-tier recheck."
  exit 2
fi
if [ "$after_bad" -ne 0 ]; then
  echo "REGRESSION: real leak=0, but servers still unregistered AFTER deferred tier ($after_lines) -> second layer."; exit 1
fi
echo "PASS: restart observed, no real leak, all cells unregistered_after_tier=0"; exit 0
