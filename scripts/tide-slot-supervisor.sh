#!/bin/bash
# 2026-12-20 #41: 槽位补员必须独立于 launcher 拍（一拍里 4 个 drive 段各可跑满 420s，
# 原先只在拍首 slot_up，worker 退出后最多 28min 不补，槽位从 18 掉到 10）。
# 本脚本为常驻单实例：每 10s 精确统计 slot-worker 数量并补足到 TIDE_SLOT_TARGET。
set -u
REPO=${TIDE_DRIVE_REPO:-/Users/chengsishi/finddata/paas-tide}  # // absolute-ok: machine-local launchd daemon; these paths ARE the deployment fact
CODE_ROOT=${TIDE_CODE_ROOT:-$REPO}
D=${TIDE_DISPATCH_DIR:-$HOME/.facet/dispatch}
PIDFILE="$D/slot-supervisor.pid"
LOG=${TIDE_SLOT_SUPERVISOR_LOG:-/tmp/tide-slot-supervisor.log}
mkdir -p "$D"
pump_mode() {
  if [ -n "${TIDE_PUMP_MODE:-}" ]; then printf '%s' "$TIDE_PUMP_MODE" | tr -d '[:space:]'; return; fi
  if [ -f "$D/pump-mode" ]; then tr -d '[:space:]' < "$D/pump-mode" 2>/dev/null; return; fi
  printf 'sprint'
}
if [ -f "$PIDFILE" ]; then
  old=$(cat "$PIDFILE" 2>/dev/null || true)
  if [ -n "$old" ] && kill -0 "$old" 2>/dev/null && ! ps -p "$old" -o stat= 2>/dev/null | grep -q '^ *Z' && ps -p "$old" -o command= 2>/dev/null | grep -q 'tide-slot-supervisor\.sh'; then
    exit 0
  fi
fi
echo $$ > "$PIDFILE"
trap 'rm -f "$PIDFILE"' EXIT
trap 'rm -f "$PIDFILE"; exit 0' INT TERM
want=${TIDE_SLOT_TARGET:-18}
interval=${TIDE_SLOT_SUPERVISOR_INTERVAL:-10}
echo "$(date '+%F %T') supervisor up pid=$$ repo=$REPO code=$CODE_ROOT want=$want interval=${interval}s mode=$(pump_mode)" >> "$LOG"
last_mode=""
while true; do
  mode=$(pump_mode)
  if [ "$mode" != "$last_mode" ]; then
    echo "$(date '+%F %T') pump mode=$mode (legacy slot refill $( [ "$mode" = "tide" ] && echo active || echo paused ))" >> "$LOG"
    last_mode=$mode
  fi
  if [ "$mode" != "tide" ]; then
    sleep "$interval" & wait $! 2>/dev/null || true
    continue
  fi
  # Do not refill legacy Tide slots while a Fast Sprint loop is still alive:
  # switching to tide waits for the sprint runner to drain instead of opening
  # 18 + 18 concurrent sessions.
  sp=$(cat "$D/sprint-runner.pid" 2>/dev/null || true)
  if [ -n "$sp" ] && kill -0 "$sp" 2>/dev/null; then
    sleep "$interval" & wait $! 2>/dev/null || true
    continue
  fi
  want=${TIDE_SLOT_TARGET:-18}
  have=$(pgrep -f '[n]ode .*/scripts/tide-slot-worker\.mjs$' | wc -l | tr -d ' ')
  if [ "$have" -lt "$want" ]; then
    i=0
    while [ "$have" -lt "$want" ]; do
      used_ids=""
      for p in $(pgrep -f '[n]ode .*/scripts/tide-slot-worker\.mjs$' || true); do
        id=$(ps eww -p "$p" 2>/dev/null | tr ' ' '\n' | sed -n 's/^TIDE_SLOT_ID=//p' | head -1)
        [ -n "$id" ] && used_ids="$used_ids $id"
      done
      # shellcheck disable=SC2086
      next_id=$(node "$CODE_ROOT/scripts/tide-slot-seat.mjs" "$$" "$want" $used_ids)
      [ -n "$next_id" ] || break
      i=$((i + 1))
      # 资源预算（2026-12-21，8GB 机实测超卖）：每个槽位自身 1 条同步连接
      # (pg-sync worker) + 池上限 TIDE_PG_POOL_MAX。按池默认 20 计算，18 槽
      # = 18×(1+20)=378 > PG max_connections(300)，必然一半槽位连不上库。
      # 槽位同一时刻只跑 1 张卡，2 条池连接足够；堆上限压到 256MB 防止单槽
      # 在 8GB 机上漂到 500MB+。
      TIDE_SLOT_ID="$next_id" \
      TIDE_PG_POOL_MAX="${TIDE_SLOT_PG_POOL_MAX:-2}" \
      nohup node --max-old-space-size="${TIDE_SLOT_HEAP_MB:-256}" "$CODE_ROOT/scripts/tide-slot-worker.mjs" >> /tmp/pull-slots.log 2>&1 &
      have=$((have + 1))
    done
    echo "$(date '+%F %T') refilled +$i -> want=$want" >> "$LOG"
  fi
  sleep "$interval" & wait $! 2>/dev/null || true
done
