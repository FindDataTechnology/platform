#!/bin/zsh
# 幕僚团进度进料（add-progress-feed 3.x）——launchd 调用，每 12 小时一次。
#
# 为什么在本机扫、在 pod 里写：
#   · 扫必须在本机——进料要读**真实 git 工作树**（未提交改动、在途 change、handoff 标题）；
#     pod 里没有 git 二进制，/app 只是镜像快照，扫出来的"进度"不是主人看到的那份。
#   · 写必须在 pod 里——人要读到这张页，就得写进**会话读者真正能看到的根**。
#     实测：交互会话（网页/微信）跑在主 dsh 子进程上，用共享 patch = 主人的 person 令牌，
#     成员私有 patch 只挂 worker slot。所以写 `d/<fleetId>/shared` 的页，会话里**永远读不到**
#     （书记会如实答「进度未知」）。person 令牌只存在 pod 内，所以写入腿在 pod 里跑，
#     令牌不过网络、不落本机。本机只保存成员令牌（窄），用于将来的 worker 载体。
#
# 不重试到成功：失败记一行、非零退出。判据是"上一张页的 as_of 停摆"，不是"某次跑通了"。
set -u

ENV_FILE="$HOME/.fd/progress-feed.env"
FEEDER="/Users/chengsishi/finddata/paas/scripts/progress-feed.mjs"
LOG="$HOME/.fd/progress-feed.log"
KEEP_BYTES=200000
KUBECTL=/opt/homebrew/bin/kubectl
CTX=cheap-ts
NS=fd-prod
OWNER=aloadtree@gmail.com

log() { echo "[$(date -u +%FT%TZ)] $*" >> "$LOG"; }

if [[ ! -r "$ENV_FILE" ]]; then
  log "FAILED: 缺 $ENV_FILE（成员令牌）"
  exit 2
fi
set -a; . "$ENV_FILE"; set +a

log "run start"

# ① 本机合成正文（零依赖、无 LLM、不联网）
BODY=/tmp/fd-progress-body-$$.txt
HEAD_FILE=/tmp/fd-progress-head-$$.txt
/opt/homebrew/bin/node --input-type=module -e '
import { scan, compose, sourceHeadOf } from "/Users/chengsishi/finddata/paas/scripts/progress-feed.mjs";
import { writeFileSync } from "node:fs";
const asOf = new Date().toISOString().replace(/\.\d+Z$/, "Z");
const { status, blocks } = scan("/Users/chengsishi/finddata");
if (!status.repos) { console.error("no repos"); process.exit(1); }
writeFileSync(process.argv[1], compose(blocks, status, asOf));
// source_head 与成员令牌那条腿共用同一个定义（progress-feed.mjs 的 sourceHeadOf）。
// 不写它，书记读到的进度页就没有可核对的提交坐标（2026-11-12 实测过这个缺口）。
writeFileSync(process.argv[2], sourceHeadOf(blocks));
console.log(asOf + " repos=" + status.repos + " changes=" + status.changes + " head=" + sourceHeadOf(blocks, 2));
' "$BODY" "$HEAD_FILE" >> "$LOG" 2>&1
if [[ $? -ne 0 || ! -s "$BODY" ]]; then
  log "FAILED: 本机合成失败"
  rm -f "$BODY" "$HEAD_FILE"
  exit 1
fi
SOURCE_HEAD=$(/bin/cat "$HEAD_FILE" 2>/dev/null)
AS_OF=$(/usr/bin/head -c 400 "$BODY" | /usr/bin/grep -o 'as_of：`[^`]*`' | /usr/bin/sed 's/.*`\(.*\)`/\1/')
if [[ -z "$AS_OF" ]]; then
  log "FAILED: 正文里读不到 as_of（不猜）"
  rm -f "$BODY"
  exit 1
fi

# ② 送进 pod 并用 person 令牌写主人根（令牌只在 pod 内）
#
# 选目标 pod 的两条判据，都是 2026-11-16 实历换来的：
#   ① 按**标签**选（`app.kubernetes.io/name=platform`），不按名字前缀——同一个
#      fd-prod 里 `platform-demo-*`（四段）与 `platform-capability-alerts-*` 都长得
#      像 `platform-`；前缀正则是在赌排序，标签才是声明。
#   ② **逐个探活**再定：排期那轮唯一的候选 pod 所在节点的 kubelet 不可达
#      （`error dialing backend: proxy error … 100.64.0.14:10250, code 502`），
#      四条命令全打在同一个 pod 上 ⇒ 整轮 exit=1，进度页停摆到下一轮（12h）。
#      滚动时总有健康副本，换一个**不是**"重试到成功"：同一个 pod 绝不重试，
#      只把它记进 note 行，让「谁被跳过」在日志里可查。
SKIPPED=""
POD=""
for cand in $("$KUBECTL" --context "$CTX" -n "$NS" get pods \
                 -l app.kubernetes.io/name=platform \
                 --field-selector=status.phase=Running \
                 -o custom-columns=:metadata.name 2>/dev/null); do
  if "$KUBECTL" --context "$CTX" -n "$NS" exec "$cand" -c platform -- true >> "$LOG" 2>&1; then
    POD="$cand"
    break
  fi
  SKIPPED="$SKIPPED $cand"
done
if [[ -z "$POD" ]]; then
  log "FAILED: 没有探活通过的 platform pod（候选:${SKIPPED:- 无}）"
  rm -f "$BODY" "$HEAD_FILE"
  exit 1
fi
[[ -n "$SKIPPED" ]] && log "note: 跳过探活失败的副本:$SKIPPED（本轮用 $POD）"
# 自愈：pod 会滚动，/data/staff 在 PVC 上留得住，但 node_modules 是指向 /app 的软链、
# 写入腿脚本也可能被新镜像覆盖——每次都重建一次，别让"缺一个文件"变成静默的进料中断。
"$KUBECTL" --context "$CTX" -n "$NS" exec "$POD" -c platform -- sh -c \
  'mkdir -p /data/staff && ln -sfn /app/node_modules /data/staff/node_modules' >> "$LOG" 2>&1
"$KUBECTL" --context "$CTX" -n "$NS" cp "$HOME/.fd/staff-write.mjs" "fd-prod/$POD:/data/staff/write-person-progress.mjs" -c platform >> "$LOG" 2>&1
"$KUBECTL" --context "$CTX" -n "$NS" cp "$BODY" "fd-prod/$POD:/data/staff/feed-body.txt" -c platform >> "$LOG" 2>&1 || {
  # 这一步失败必须停：pod 里 /data/staff 在 PVC 上，上一轮的 feed-body.txt 还在，
  # 后面那条 exec 会拿**旧正文**配上**新 as_of** 写出一页——新鲜的是时间戳，
  # 内容却是上一轮的，而判据（as_of 有没有走）会一路绿。
  log "FAILED: 正文没送进 pod（$POD），不拿上一轮的正文凑数"
  rm -f "$BODY" "$HEAD_FILE"
  exit 1
}
"$KUBECTL" --context "$CTX" -n "$NS" exec "$POD" -c platform -- sh -c \
  "cd /app && node /data/staff/write-person-progress.mjs /data/staff/feed-body.txt '$AS_OF' '$OWNER' progress '$SOURCE_HEAD'" >> "$LOG" 2>&1
code=$?
rm -f "$BODY" "$HEAD_FILE"

log "run end exit=$code as_of=$AS_OF source_head=${SOURCE_HEAD:+yes} pod=$POD"

if [[ -f "$LOG" ]]; then
  size=$(/usr/bin/wc -c < "$LOG" | /usr/bin/tr -d ' ')
  if [[ "$size" -gt "$KEEP_BYTES" ]]; then
    /usr/bin/tail -c "$KEEP_BYTES" "$LOG" > "$LOG.tmp" && /bin/mv "$LOG.tmp" "$LOG"
  fi
fi
exit $code
