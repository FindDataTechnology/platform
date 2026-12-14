#!/bin/bash
# 正本：fd-infra-deploy/tools/paas_ci_mirror_sync.sh（改动请改正本，然后跑 scripts/sync_root_copies.py --from-canonical paas_ci_mirror_sync.sh）
# Keep FindDataTechnology/platform (the public CI repo) on the current真源 commit.
#
# WHY
# ---
# Actions only run on the public repo; the private one is blocked by billing
# ("The job was not started because recent account payments have failed"), so
# every gate there has never executed. That makes `platform` the only place CI
# can judge code — but nothing published it automatically. `.git/hooks/post-push`
# pointed at scripts/hooks/post-push-ci-mirror.sh, and **git has no post-push
# hook**, so that chain never ran once. Snapshots were published by hand, which
# meant every gap between a landing and a manual publish left CI judging old
# code while reading green (the 2026-11-13→17 failure shape, again).
#
# WHAT IT DOES
# ------------
#   check-ci-mirror.mjs exits 0 = in sync (do nothing)
#                        1 = behind  (cut a snapshot and publish it)
#                        2 = unknown (do nothing — never guess)
# Both steps are the exact commands a human runs; this only supplies the timer.
#
# ── WHY THE TIMER IS SLOW (measured 2026-11-23) ──────────────────────────────
# A publish is a push to the same branch, and GitHub cancels the QUEUED run of a
# superseded push. With several sessions landing every 2-3 minutes and a CI whose
# lint+unit+e2e suite takes far longer than that, an eager publisher means CI is
# always cancelled and never concludes — 32 runs on this repo, zero successes,
# and the cancel rate tracked the publish rate exactly. Waiting for an idle
# window does not help either: no such window exists at that landing rate.
#
# So the timer runs OFTEN (see the launchd interval, hours not minutes) and the
# busy guard below still applies. The trade is deliberate: CI judges code that is
# a few hours old, instead of never finishing at all. `check-ci-mirror.mjs`
# always reports the gap, so staleness stays visible rather than reading green.
#
# The snapshot is cut from `gitee/main` explicitly, never `--ref HEAD`: the
# working tree carries other sessions' in-flight edits, and `--ref HEAD` has
# already shipped a feature branch's files into the public repo twice.
#
# Push it with --stack so the publish is a fast-forward and the public history
# stays traceable to the private commit it came from.
#
# ── 2026-12-14: 泵存活 ≠ 泵有效（openspec: tide-snapshot-pump-not-starving）──
# 实测：泵每拍 rc=0、锁拿到、日志有输出，却连续 5 小时没切出快照。两个根因
# 都会把「饿死」长成「正常输出」：
#   ① 谱系门从 pod 判不出（pod 离线 / kubectl 上下文漂移）就每拍拒切，日志只有一行 ✗；
#   ② busy guard 见到任何 queued/in_progress 就跳，CI 排队时该条件几乎恒真。
# 现在两件事都有界、都留痕，判定本身在 scripts/lib/snapshot-pump-policy.mjs
# （纯函数 + 单测 scripts/lib/snapshot-pump-policy.test.mjs）：
#   · 谱系「判不出」连续 N 拍（默认 3）→ 自动带 SNAPSHOT_SKIP_LINEAGE_CHECK=1 切，
#     提交信息追加 [lineage-unreadable: <pod错误摘要>]；谱系「真断」永远拒切。
#   · 队列持续 > T（默认 45 分钟）→ 不再等（仍不 cancel 任何 run）。
#   · 每拍一行 pump: skipped(<reason>) since <ts> (age <n>m)，饿超阈值带 WARN。
set -uo pipefail

# Dedicated worktree pinned to gitee/main, NOT the shared checkout: the shared
# checkout sits on whatever branch a parallel session left behind, and its copy
# of make-public-snapshot.mjs may predate the additive fix (measured 12-12:
# mirror dead 15h because that branch's script refused the 16 public-only files).
REPO=/Users/chengsishi/finddata/paas-snap-wt  // absolute-ok: pump runs only on this Mac; the snapshot worktree is machine-local by design
LOG=/tmp/paas-ci-mirror.log
STATE=/tmp/paas-ci-mirror.pump-state.json
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

# Self-heal: the pinned worktree can be swept away by a worktree cleanup
# (measured 2026-12-14: someone's hygiene pass deleted paas-snap-wt; the pump
# exited 1 and the snapshot chain silently stopped). If the dir is gone,
# recreate it from the main checkout — the pin is reproducible by design.
if [ ! -d "$REPO" ]; then
  MAIN=/Users/chengsishi/finddata/paas  // absolute-ok: same machine-bound self-heal source checkout
  echo "  ↻ $REPO missing — recreating from $MAIN gitee/main" >>"$LOG"
  git -C "$MAIN" worktree add "$REPO" gitee/main >>"$LOG" 2>&1 || {
    echo "✗ cannot recreate $REPO" >>"$LOG"; exit 1; }
fi
cd "$REPO" || { echo "✗ cannot enter $REPO" >>"$LOG"; exit 1; }
# Shallow-history guard (2026-12-14): a shallow clone's history STOPS at the
# fetch boundary — the lineage gate then reads the deployed baseline as "not in
# history" and refuses every cut, which looks like a lineage regression but is
# really invisible history. Name the condition in the log so the refusal is
# diagnosable, and try one unshallow when the boundary is recent (a clone from
# today's fetch will heal; a legit v1.0.0 boundary stays).
if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = "true" ]; then
  BOUNDARY=$(head -1 "$(git rev-parse --git-dir)/shallow" 2>/dev/null)
  echo "  ⚠ shallow clone — history stops at ${BOUNDARY:-?}; lineage gate may read deployed baseline as missing" >>"$LOG"
  if [ -n "$BOUNDARY" ] && [ "$(git log -1 --format=%ct "$BOUNDARY" 2>/dev/null || echo 0)" -gt "$(( $(date +%s) - 3*86400 ))" ]; then
    echo "  ↻ shallow boundary is <3d old — unshallowing once" >>"$LOG"
    git fetch gitee --unshallow >>"$LOG" 2>&1 || echo "  ✗ unshallow failed (continuing; lineage gate will say 判不出)" >>"$LOG"
  fi
fi
# A pinned worktree drifts: fetch and fast-forward gitee/main before judging, so
# the snapshot is cut from TODAY's source, not the day the worktree was made.
git fetch gitee main >>"$LOG" 2>&1 && git merge --ff-only gitee/main >>"$LOG" 2>&1 || {
  echo "  ⚠ cannot fast-forward $REPO to gitee/main — publishing from the stale pin" >>"$LOG"; }
echo "--- $(date -u +%Y-%m-%dT%H:%M:%SZ) ci-mirror tick" >>"$LOG"

# One publisher at a time. Two overlapping runs each cut a snapshot from the
# same base and both push, so the second either loses the lease or publishes a
# duplicate of a tree that is already current (observed 2026-11-23 18:17/18:20:
# two identical `snapshot: paas gitee/main 48d30ab09` commits three minutes
# apart). macOS has no flock(1), so this is mkdir — atomic on POSIX — with the
# holder's pid inside. A stale lock (killed run) is reclaimed only when its pid
# is gone, so a wedged timer cannot survive a restart.
LOCK=/tmp/paas-ci-mirror.lockdir
if ! mkdir "$LOCK" 2>/dev/null; then
  holder=$(cat "$LOCK/pid" 2>/dev/null || echo "")
  if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then
    echo "  another publish is running (pid $holder) — skipping this tick" >>"$LOG"
    exit 0
  fi
  echo "  reclaiming stale lock (pid ${holder:-unknown} gone)" >>"$LOG"
  rm -rf "$LOCK"
  mkdir "$LOCK" 2>/dev/null || exit 0
fi
echo $$ >"$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT

node scripts/check-ci-mirror.mjs >>"$LOG" 2>&1
rc=$?
case $rc in
  0) exit 0 ;;                       # in sync
  1) ;;                              # behind → publish below
  *) echo "  unknown state (rc=$rc) — not publishing" >>"$LOG"; exit 0 ;;
esac

# ── 每拍判定：谱系三态 + busy 有界等待 ───────────────────────────────────────
# shell 只做探针与执行；判据（何时跳、何时降级切、何时不再等）全在
# scripts/lib/snapshot-pump-policy.mjs，那里有单测钉住正反例。
REF_SHA=$(git rev-parse gitee/main 2>/dev/null) || { echo "  ✗ cannot resolve gitee/main" >>"$LOG"; exit 0; }

# 谱系探针：0=ok / 1=真断 / 2=判不出（pod 读不到）。--json 让 why 可直接当摘要。
LINEAGE_JSON=$(node scripts/check-snapshot-base-lineage.mjs --json \
  --deployed-from-pod "${FD_DEPLOY_NAME:-platform}" --candidate "$REF_SHA" 2>>"$LOG")
lineage_eval=$(node -e '
const v = JSON.parse(process.argv[1]);
console.log(v.code === 0 ? "ok" : v.code === 1 ? "regression" : "unreadable");
console.log(String(v.why || "").replace(/\s+/g, " ").slice(0, 120));
' "$LINEAGE_JSON" 2>/dev/null) || lineage_eval=$'unreadable\nlineage probe output unparseable'
LINEAGE_STATE=$(printf '%s\n' "$lineage_eval" | head -1)
LINEAGE_WHY=$(printf '%s\n' "$lineage_eval" | tail -n +2 | head -1)

# busy 探针：数在跑/排队的 run，并给最早那笔的 createdAt（有界等待要用它算 age）。
BUSY_JSON=$(gh api "repos/FindDataTechnology/platform/actions/runs?per_page=20" \
  --jq '[.workflow_runs[]|select(.status=="queued" or .status=="in_progress")]|{count:length,oldest:(map(.created_at)|sort|first)}' 2>/dev/null)
if [ -z "$BUSY_JSON" ]; then
  BUSY=unknown
  QUEUE_OLDEST=""
else
  BUSY=$(node -e 'const v=JSON.parse(process.argv[1]);console.log(v.count ?? 0)' "$BUSY_JSON" 2>/dev/null)
  QUEUE_OLDEST=$(node -e 'const v=JSON.parse(process.argv[1]);console.log(v.oldest ?? "")' "$BUSY_JSON" 2>/dev/null)
  [ -n "$BUSY" ] || BUSY=unknown
fi

POLICY_ARGS=(--lineage "$LINEAGE_STATE" --lineage-summary "$LINEAGE_WHY" --busy "$BUSY" --state "$STATE")
[ -n "${QUEUE_OLDEST:-}" ] && POLICY_ARGS+=(--queue-oldest "$QUEUE_OLDEST")
POLICY_OUT=$(node scripts/lib/snapshot-pump-policy.mjs decide "${POLICY_ARGS[@]}" 2>>"$LOG")
POLICY_RC=$?
printf '%s\n' "$POLICY_OUT" >>"$LOG"
POLICY_MARKER=$(printf '%s\n' "$POLICY_OUT" | sed -n 's/^marker: //p')
case $POLICY_RC in
  0) ;;                                        # cut：谱系 ok，队列空闲/已超时
  10) export SNAPSHOT_SKIP_LINEAGE_CHECK=1 ;; # cut-with-skip-flag：判不出已连续 N 拍，有界降级
  11) exit 0 ;;                                # skip：reason 已在上面那一行日志里
  *) echo "  ? 判据脚本没跑成 (rc=$POLICY_RC) — 本拍不切；看上面的 stderr" >>"$LOG"; exit 0 ;;
esac

# Snapshot from the true source, stacked on the published main (fast-forward).
node scripts/make-public-snapshot.mjs --ref gitee/main --stack git@github.com:FindDataTechnology/platform.git >>"$LOG" 2>&1
if [ $? -ne 0 ]; then
  echo "  ✗ snapshot refused — see $LOG" >>"$LOG"
  exit 0                            # never fail the timer
fi

# 判不出而降级切的这刀必须在提交信息里留痕（否则跳过谱系门这件事会蒸发）。
# 导出器自己不会写 marker，所以只在 snapshot 仓里把摘要追加到既有 subject 后面：
# tide gate 的映射正则只认前缀 "snapshot: paas <ref> <sha>"，追加不影响。
if [ -n "${POLICY_MARKER:-}" ]; then
  OUT=dist-opensource/platform
  MSG=$(git -C "$OUT" log -1 --format=%s 2>/dev/null)
  if [ -n "$MSG" ]; then
    git -C "$OUT" -c user.name="Platform Release" -c user.email=release@localhost \
      commit -q --amend -m "$MSG $POLICY_MARKER" >>"$LOG" 2>&1 \
      || echo "  ✗ could not append $POLICY_MARKER to the snapshot commit" >>"$LOG"
  fi
fi

node scripts/publish-ci-mirror.mjs >>"$LOG" 2>&1
if [ $? -ne 0 ]; then
  echo "  ✗ publish failed — see $LOG" >>"$LOG"
  exit 0
fi

node scripts/check-ci-mirror.mjs >>"$LOG" 2>&1
echo "  done (verify rc=$?)" >>"$LOG"
