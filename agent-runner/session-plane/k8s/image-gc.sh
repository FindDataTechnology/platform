#!/bin/bash
# ── session-plane 节点侧 image-gc（execution-plane-decoupling 7.2）──────────────
#
# 老逻辑（fd-infra-deploy/tools/containerd-gc.sh 的 pinned_set 分支）只算钉住集，
# 没有「有 Pending pod 就跳过」与「租约最小年龄 ≥ 最坏拉取 × 1.5」这两道护栏。
# 本脚本是 session-plane 感知版：所有回收决定都过 7.1 的 shouldReclaimImage
# （经 scripts/image-gc-guard.mjs 调用 image-gc-guard.js 的 decideImageGc），
# 每一步探测失败都按保守跳过处理（宁可少删，不删错）。
#
# 决定来源：
#   1) Pending pod 计数：kubectl get pods --field-selector=status.phase=Pending -o name
#   2) 钉住集：kubectl get pods,deployments,statefulsets,daemonsets,replicasets,cronjobs,jobs -A -o json
#      的 image 字段（递归，含 Job/CronJob 模板）+ 租约 in-use 清单（一行一个镜像引用）
#   3) 候选：crictl images -o json 的 repoDigests（没有 digest 才用 repoTags）
# 退出码：0 已执行（或 DRY_RUN 演示）；3 守卫跳过（不删任何镜像）；2 守卫调用失败/参数错。
#
# 可配置环境变量：GC_KUBECTL GC_CRICTL NODE_BIN GC_GUARD_SCRIPT GC_NAMESPACE GC_KUBECONFIG
#   GC_STORE GC_LOG GC_LOCK GC_IN_USE_FILE LEASE_MIN_AGE PULL_WORST_CASE PULL_WORST_CASE_GUARD DRY_RUN
set -u
export PATH="/var/lib/rancher/k3s/data/current/bin:${PATH:-/usr/bin:/bin}"
export CONTAINERD_ADDRESS="${CONTAINERD_ADDRESS:-/run/k3s/containerd/containerd.sock}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
GC_KUBECTL="${GC_KUBECTL:-kubectl}"
GC_CRICTL="${GC_CRICTL:-crictl}"
NODE_BIN="${NODE_BIN:-node}"
GC_GUARD_SCRIPT="${GC_GUARD_SCRIPT:-$ROOT_DIR/scripts/image-gc-guard.mjs}"
GC_NAMESPACE="${GC_NAMESPACE:-default}"
GC_KUBECONFIG="${GC_KUBECONFIG:-}"
GC_STORE="${GC_STORE:-/var/lib/facet-session-plane}"
GC_LOG="${GC_LOG:-/var/log/facet-session-plane-image-gc.log}"
GC_LOCK="${GC_LOCK:-/var/run/facet-session-plane-image-gc.lock}"
GC_IN_USE_FILE="${GC_IN_USE_FILE:-$GC_STORE/in-use-images.txt}"
LEASE_MIN_AGE="${LEASE_MIN_AGE:-900}"
PULL_WORST_CASE="${PULL_WORST_CASE:-300}"
PULL_WORST_CASE_GUARD="${PULL_WORST_CASE_GUARD:-1.5}"
DRY_RUN="${DRY_RUN:-0}"

mkdir -p "$GC_STORE" "$(dirname "$GC_LOG")" "$(dirname "$GC_LOCK")" 2>/dev/null || true
log() { echo "$(date -u +%FT%TZ) $*" >> "$GC_LOG" 2>/dev/null || true; }

# 单实例锁：mkdir 原子创建（不依赖 flock，macOS 离线回归也能跑）；残留锁目录按陈旧处理需人工确认。
if ! mkdir "$GC_LOCK" 2>/dev/null; then
  log "another run holds the lock ($GC_LOCK), skip"
  exit 0
fi
TMP="$(mktemp -d 2>/dev/null || mktemp -d -t facet-image-gc)"
cleanup() {
  rm -rf "$TMP"
  rmdir "$GC_LOCK" 2>/dev/null || true
}
trap cleanup EXIT

KCFG=()
if [ -n "$GC_KUBECONFIG" ]; then KCFG=(--kubeconfig "$GC_KUBECONFIG"); fi
GUARD_ARGS=()

# 1) Pending pod 计数。查询失败 → --pending-unknown（守卫直接跳过，不删任何镜像）。
if "$GC_KUBECTL" ${KCFG[@]+"${KCFG[@]}"} --request-timeout=20s get pods -n "$GC_NAMESPACE" \
    --field-selector=status.phase=Pending -o name > "$TMP/pending.txt" 2> "$TMP/kubectl-pending.err"; then
  PENDING_COUNT=$(sed '/^[[:space:]]*$/d' "$TMP/pending.txt" | wc -l | tr -d ' ')
  GUARD_ARGS+=(--pending-pods "$PENDING_COUNT")
else
  GUARD_ARGS+=(--pending-unknown)
fi

# 2) 钉住集：所有工作负载（含 CronJob/Job 模板、initContainers）引用的镜像。
#    读不到或解析出空集 → guard CLI 按 pinned-unknown 跳过（宁可少删，不删错）。
if "$GC_KUBECTL" ${KCFG[@]+"${KCFG[@]}"} --request-timeout=20s get \
    pods,deployments,statefulsets,daemonsets,replicasets,cronjobs,jobs -A -o json \
    > "$TMP/workloads.json" 2> "$TMP/kubectl-workloads.err" && [ -s "$TMP/workloads.json" ]; then
  GUARD_ARGS+=(--pinned-k8s-json "$TMP/workloads.json")
else
  GUARD_ARGS+=(--unknown-pinned)
fi

# 3) 节点上的候选镜像。读不到 → --unknown-candidates。
if "$GC_CRICTL" images -o json > "$TMP/images.json" 2> "$TMP/crictl-images.err" && [ -s "$TMP/images.json" ]; then
  GUARD_ARGS+=(--crictl-json "$TMP/images.json")
else
  GUARD_ARGS+=(--unknown-candidates)
fi

# 4) 租约 in-use 清单（调度层侧写入：正在被会话租约引用的镜像，一行一个；文件不存在不算故障）。
if [ -f "$GC_IN_USE_FILE" ]; then GUARD_ARGS+=(--in-use-file "$GC_IN_USE_FILE"); fi

"$NODE_BIN" "$GC_GUARD_SCRIPT" ${GUARD_ARGS[@]+"${GUARD_ARGS[@]}"} \
  --lease-min-age "$LEASE_MIN_AGE" --pull-worst-case "$PULL_WORST_CASE" --guard "$PULL_WORST_CASE_GUARD" \
  --reclaimable-out "$TMP/reclaimable.txt" > "$TMP/guard.json" 2> "$TMP/guard.err"
GRC=$?

if [ "$GRC" -ne 0 ] && [ "$GRC" -ne 3 ]; then
  log "FAIL guard rc=$GRC: $(head -c 400 "$TMP/guard.err" 2>/dev/null | tr '\n' ' ')"
  exit 2
fi
SUMMARY="$(tr -d '\n' < "$TMP/guard.json" 2>/dev/null | head -c 800)"
if [ "$GRC" -eq 3 ]; then
  log "skip (guard): $SUMMARY"
  exit 3
fi

if [ "$DRY_RUN" = "1" ]; then
  dry=0
  while IFS= read -r ref; do
    [ -n "$ref" ] || continue
    dry=$((dry+1))
    log "DRY would rmi $ref"
  done < "$TMP/reclaimable.txt"
  log "done dry-run: would_remove=$dry | $SUMMARY"
  exit 0
fi

removed=0
kept=0
while IFS= read -r ref; do
  [ -n "$ref" ] || continue
  # 被运行中容器占用时 rmi 会失败 —— 那正是我们要的保守结果（计 kept，不重试不强删）。
  if "$GC_CRICTL" rmi "$ref" >/dev/null 2>&1; then
    removed=$((removed+1))
    log "rmi $ref (not pinned, guard passed)"
  else
    kept=$((kept+1))
    log "kept $ref (crictl rmi refused / still in use)"
  fi
done < "$TMP/reclaimable.txt"
log "done: removed=$removed kept=$kept | $SUMMARY"
exit 0
