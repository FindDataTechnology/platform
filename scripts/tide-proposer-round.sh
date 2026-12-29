#!/usr/bin/env bash
# ── tide-proposer-round: 提案岗回合入口（隔拍闸 + 回合 + 点火）─────────────
#
# 由 `scripts/tide-launch.sh` 的 maint_run proposer 调用；把「这一拍跑不跑」
# 从 shell 里的一行无条件下发，改成可复算的判决：
#
#   node scripts/tide-proposer-gate.mjs → `<run|skip> <mode|reason>`
#     run round  ：载体 change 目录可读 → 沿用卡片回合（tide-run-backlog）
#     run script ：载体只剩归档副本     → 确定性退路（sweep 脚本 + first-dispatch）
#     skip ...   ：不点火，只留日志行
#
# 判决口径见 scripts/tide-proposer-gate.mjs 头注释（只认 gaps 轴；三纸面轴
# 2026-12-20 已退场）。本脚本不写台账、不建 change（点火交由 drive 的
# first-dispatch 走常规通道）。
#
# 用法: bash scripts/tide-proposer-round.sh [REPO] [WT]
#   REPO  主仓（默认 = 本脚本所在仓的上级）
#   WT    提案岗工作树（默认 $TIDE_PROPOSER_WT 或 ~/finddata/paas-tide-drive-tide-proposer-sweep-wt）
# 环境: TIDE_PROPOSER_CHANGE (默认 tide-proposer-sweep)、TIDE_PROPOSER_FORCE=1、
#       TIDE_PROPOSER_BATCH (默认 2，与规格 WIP 闸一致)、TIDE_PROPOSER_CAP (默认 3600s)

set -uo pipefail

REPO="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
PROP_WT="${2:-${TIDE_PROPOSER_WT:-$HOME/finddata/paas-tide-drive-tide-proposer-sweep-wt}}"
CHANGE="${TIDE_PROPOSER_CHANGE:-tide-proposer-sweep}"
BATCH="${TIDE_PROPOSER_BATCH:-2}"
CAP="${TIDE_PROPOSER_CAP:-3600}"

log() { echo "[proposer-round] $*"; }

if [ ! -d "$PROP_WT" ]; then
  git -C "$REPO" worktree add "$PROP_WT" --detach gitee/main -q 2>/dev/null || true
fi
if [ ! -d "$PROP_WT" ]; then
  log "⚠ worktree add failed — round skipped (不跑主树)"
  exit 0
fi
timeout 60 git -C "$PROP_WT" fetch gitee main -q 2>/dev/null \
  && timeout 60 git -C "$PROP_WT" reset --hard gitee/main -q 2>/dev/null

DEC="$(node "$PROP_WT/scripts/tide-proposer-gate.mjs" --repo "$PROP_WT" --change "$CHANGE" --force "${TIDE_PROPOSER_FORCE:-0}" 2>&1)"
log "gate: $DEC"

case "$DEC" in
  "run round")
    # 不再带 `--force-redo bl-<change>`：那是「整 change 占位卡」时代的语法。
    # 载体有 tasks.yaml 后按卡派发（bl-<change>--1.1 …），每波是新卡；对不存在
    # 的占位卡 id 做 force-redo 只会制造一条失败行。
    TIDE_PROPOSER_BATCH="$BATCH" timeout "$CAP" \
      node "$REPO/scripts/tide-run-backlog.mjs" --changes "$CHANGE" --role proposer --harness claude \
      --fleet "blueprint-sweep-$(date +%m%d%H)" --repo "$PROP_WT" --cwd "$PROP_WT" \
      --allow-in-flight
    ;;
  "run script")
    TIDE_PROPOSER_BATCH="$BATCH" timeout "$CAP" \
      node "$PROP_WT/scripts/tide-proposer-sweep.mjs" --batch "$BATCH" --repo "$PROP_WT"
    ( cd "$PROP_WT" && timeout 120 node scripts/tide.mjs drive --first-dispatch --limit 3 )
    ;;
  skip*)
    log "round skipped — gate: ${DEC}（无缺蓝图领域即不空烧）"
    ;;
  *)
    log "⚠ gate 异常，保守跳过: $DEC"
    ;;
esac
