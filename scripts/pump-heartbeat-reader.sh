#!/bin/bash
# 泵心跳定时读者（tide-pump-heartbeat-and-versioned-launcher 1.1）
#
# constraint closed-loop-must-have-probe-and-reader：宣称「闭环/已通电」的链 MUST
# 有链探针（probe-pump-heartbeat.mjs，四态退出码）+ **定时读者**（本脚本，launchd
# 每 5 分钟无人值守跑）。缺一不得对外说「跑通」。
#
# 读者纪律：
#   · 退出码即判词：0=alive，1=stale/dead，2=unreadable（判不出，不记绿）。
#   · 非 alive 必须具名落 hygiene 红日志 —— MUST NOT 静默。
#   · 只在**状态变化**时追加红行（alive→stale、stale→dead 等），避免每 5 分钟刷屏
#     同一句；但恢复（→alive）也要留一行，否则「什么时候好的」查不到。
#     状态存 ~/.facet/dispatch/pump-heartbeat.last-state。
#   · 不 sleep、不轮询：它由 launchd 定时唤醒，这本身就是订阅式值守。

set -u
REPO=/Users/chengsishi/finddata/paas-tide  # // absolute-ok: machine-local launchd daemon; these paths ARE the deployment fact
PROBE="$REPO/scripts/probe-pump-heartbeat.mjs"
STATE_DIR="$HOME/.facet/dispatch"
LAST="$STATE_DIR/pump-heartbeat.last-state"
REDS="$HOME/.finddata/hygiene-reds.log"
mkdir -p "$STATE_DIR" "$(dirname "$REDS")"

now=$(date '+%Y-%m-%dT%H:%M:%S%z')
out=$(node "$PROBE" 2>&1)
rc=$?
case $rc in
  0) state=alive ;;
  2) state=unreadable ;;
  *) state=$(printf '%s' "$out" | sed -n 's/^pump-heartbeat: \([A-Z]*\).*/\1/p' | tr 'A-Z' 'a-z')
     [ -n "$state" ] || state=stale ;;
esac

prev=$(cat "$LAST" 2>/dev/null || echo "unknown")

if [ "$state" = "alive" ]; then
  if [ "$prev" != "alive" ]; then
    # 恢复：留一行，便于回答「什么时候好的」。不写红日志（不是红）。
    echo "$now pump-heartbeat: RECOVERED (prev=$prev) → alive" >> /tmp/tide-pump-heartbeat.log
  fi
else
  if [ "$state" != "$prev" ]; then
    # 状态变化才刷红：一条具名行，带探针原文（含龄期/阈值/心跳文件路径）。
    echo "$now pump-heartbeat: $state — $(printf '%s' "$out" | tr '\n' ' ')" >> "$REDS"
    echo "$now pump-heartbeat: $state — $(printf '%s' "$out" | tr '\n' ' ')" >> /tmp/tide-pump-heartbeat.log
  fi
fi

printf '%s\n' "$state" > "$LAST"
echo "$now pump-heartbeat=$state rc=$rc prev=$prev"
exit $rc
