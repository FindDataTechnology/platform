#!/bin/bash
# THE DISPATCH PLANE (user ruling 12-12: 机制处理，不靠会话智力).
# 12-13 02:30 user: 「为什么需要你手动补呢？我感觉和流水线一样的啊」——
# 旧版每 180s 扫一轮补一批 = 批量脉冲，回合结束后槽位空转最多 3 分钟。
# 现版 15s 一拍连续拉取：池子每拍补满全部空槽（回合时长 5-40min，15s 近似无感），
# 各专业轮（steward/rework/ignition/巡检）按拍数降频。
# 2026-12-21 执行面漂移根治：泵不再跑共享主树。共享主树常有多会话脏改动
# （12-21 实测：落后 gitee/main 50 提交 + 237 项别人未提交文件），ff-only 永远
# 失败 —— 主树上的修复（含 tide 自身）泵全部吃不到。泵改跑自己的专属 worktree：
# 只归泵所有，脏了可以硬重置，每 12 分钟无条件同步 gitee/main。
SHARED_REPO=/Users/chengsishi/finddata/paas-tide  # // absolute-ok: machine-local launchd daemon; these paths ARE the deployment fact
PUMP_WT=${TIDE_PUMP_WT:-/Users/chengsishi/finddata/paas-tide-pump-wt}  # // absolute-ok: machine-local launchd daemon; these paths ARE the deployment fact
pump_wt_ensure() {
  git -C "$SHARED_REPO" worktree list --porcelain 2>/dev/null | grep -qx "worktree $PUMP_WT" && return 0
  git -C "$SHARED_REPO" worktree prune 2>/dev/null
  git -C "$SHARED_REPO" worktree add "$PUMP_WT" --detach refs/remotes/gitee/main -q 2>/dev/null && return 0
  return 1
}
if [ ! -d "$PUMP_WT/.git" ] && [ ! -f "$PUMP_WT/.git" ]; then
  echo "tide launcher: ⚠ 泵专属树 $PUMP_WT 不存在——尝试重建" >> /tmp/tide-drive.log
  pump_wt_ensure || { echo "tide launcher: 专属树重建失败——退回共享主树（旧行为）" >> /tmp/tide-drive.log; PUMP_WT=$SHARED_REPO; }
fi
REPO=$PUMP_WT
# 2026-12-28 本地 runtime release 接入：代码根与落仓分离。
# 经 facet-service.mjs wrapper 启动时，FACET_RELEASE_DIR 是不可变 active release：
# 泵的代码/脚本从 release 读，PUMP_WT 只做可重置落仓（worktree/归档提交/push）。
# 直接跑（无 wrapper）时退回脚本自身所在的树，行为与旧版一致。
CODE_ROOT="${FACET_RELEASE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
export TIDE_CODE_ROOT="$CODE_ROOT"
export TIDE_FACET_CLI="$CODE_ROOT/facet/cli/facet.js"
# 2026-12-30: Tide lane 的 facet chat 必须写运行态共享 FACET 库（与 facet-work-steward 同源），
# 否则 spawn/outcome 会落本地旧 SQLite，bench-obs 采集不到。只注入 FACET_PG_URI，不改 TIDE_PG_*。
if [ -z "${FACET_PG_URI:-}" ] && [ -f "$HOME/.config/fd-shared-pg/roles.env" ]; then
  FACET_PG_URI=$(sed -n 's/^FACET_PG_URI=//p' "$HOME/.config/fd-shared-pg/roles.env" | head -1)
  [ -n "$FACET_PG_URI" ] && export FACET_PG_URI
fi
D=/Users/chengsishi/.facet/dispatch  # // absolute-ok: machine-local launchd daemon; these paths ARE the deployment fact
pump_mode() {
  if [ -n "${TIDE_PUMP_MODE:-}" ]; then printf '%s' "$TIDE_PUMP_MODE" | tr -d '[:space:]'; return; fi
  if [ -f "$D/pump-mode" ]; then tr -d '[:space:]' < "$D/pump-mode" 2>/dev/null; return; fi
  printf 'sprint'
}
dev_mode() {
  if [ -n "${TIDE_DEV_MODE:-}" ]; then printf '%s' "$TIDE_DEV_MODE" | tr -d '[:space:]'; return; fi
  if [ -n "${TIDE_SPRINT_DEV_MODE:-}" ]; then printf '%s' "$TIDE_SPRINT_DEV_MODE" | tr -d '[:space:]'; return; fi
  if [ -f "$D/dev-mode" ]; then tr -d '[:space:]' < "$D/dev-mode" 2>/dev/null; return; fi
  printf 'fast-sprint'
}
# 12-14 02:50 user：槽位提到 14，多用 claude——doubao 额度即将耗尽。
# 12-14 03:15 小时闸 60→120：实测 lane 每个回合内会开子代理会话（占 live 口径
# 10/14），真实吞吐被双重计数卡住——机制修复走 tide（live 口径只算顶层会话），
# 配置面先放宽小时闸避免空槽空转。
# 2026-12-19 21:5x 用户裁决：豆包 ACP 429 限流风暴 → 并发 24→12；harness 切 claude。
# 2026-12-19 22:4x 用户裁决：claude ACP 容量 12→18（豆包仍 429，全量走 claude）。
export TIDE_SESSION_MAX_LIVE=${TIDE_SESSION_MAX_LIVE:-18}
# 领取制（tide-dispatch-resilience E，2026-12-16）：1 = drive 只发布计划，槽位
# worker（tide-slot-worker.mjs × N）原子领取。灰度期先与推制并存；全量切换时
# 把下方 drive 的 spawn 关掉（TIDE_PULL_ONLY=1）。
export TIDE_PULL_MODE=1
export TIDE_LANE_TARGET=${TIDE_LANE_TARGET:-18}
export TIDE_SLOT_TARGET=${TIDE_SLOT_TARGET:-18}
# 2026-12-18 用户裁决「推进到完全处理」：提案岗自动立案恢复（12-16 的暂停已解除）。
export TIDE_PROPOSER_ENABLED=1
# 2026-12-16 23:5x 用户点破：「预算拉高啊，我受不了了」——120/时在本机并行
# 24 槽 × 每槽多子卡时半天就打满（121/120 实证挂住整小时），把小时闸与每会话
# 子卡上限一起抬高，让池子不再因记账窗口停摆。
export TIDE_SESSION_MAX_PER_HOUR=400
export TIDE_SESSION_MAX_CHILDREN=12
export FACET_BROWSER_BASE_URL=http://127.0.0.1:3155
export FACET_BROWSER_OWNER=owner@local
export FACET_EVIDENCE_DIR=/Users/chengsishi/.facet/evidence  # // absolute-ok: machine-local launchd daemon; these paths ARE the deployment fact
export TIDE_DRIVE_REPO=$REPO
# 环境总开关（b7 02:08 根因）：storeDir() 在 PLATFORM_DATA_DIR 未设时把全部
# store 钉到 homebrew 安装目录；设了它全部落用户目录。
export PLATFORM_DATA_DIR=$HOME/.facet/data
# 台账后端默认 SQLite；PG 需**显式开启**（2026-12-19 A/B 实测结论）。
#
# 历史：根 .env 只有离散 PG_* 变量、没有 URL，而 pgUrl() 曾只认 URL ⇒ 泵静默走了
# 367MB 的 SQLite（8.7 万事件、20+ 并发写者 = 长时间停摆的土壤）。这条已修（pgUrl
# 支持离散变量 + configureWaveLedgerDb 不再钉死 .db）。
#
# 但**不能因此默认切 PG**：同参数整轮 drive 的 A/B 实测是
#   SQLite 130.2s  vs  PG 607.2s（4.7×）
# 根因是 lib/pg-sync.js 的同步桥（worker 往返 + JSON 序列化，稳态 6.6-20ms/查询，
# 而 SQLite ~0.009ms），一轮 drive 要跑 ~676 次查询。把已知更慢的实现设成默认
# 等于用回归换迁移——所以默认 SQLite，要试 PG 时显式：
#   TIDE_PG_HOST=127.0.0.1 TIDE_PG_DATABASE=tide TIDE_PG_USER=... <启动泵>
# 桥改成批量协议（一次往返跑 N 条）之前，PG 不适合做泵的热路径。
if [ -n "${TIDE_PG_HOST:-}" ] && [ -n "${TIDE_PG_DATABASE:-}" ]; then
  export TIDE_PG_PORT=${TIDE_PG_PORT:-5432}
  export TIDE_PG_USER=${TIDE_PG_USER:-$(id -un)}
fi
# 凭证链（02:12）：runner 给 lane 设 FACET_HOME=<worktree>/.facet-home，
# provider/llm-key 解析跟着它走；显式钉 key 路径绕过隔离。
export FACET_LLM_KEY_PATH=$HOME/.facet/llm-key.json
# FACET_BIN 绝对路径（2026-12-16：doubao lane 的 ACP 子进程环境不含 /opt/homebrew/bin，
# 裸名 `facet` 解析 ENOENT 把卡烙成 failed；显式绝对路径对所有 lane 生效）
[ -x /opt/homebrew/bin/facet ] && export FACET_BIN=/opt/homebrew/bin/facet
export LLM_PROVIDERS_STORE=$HOME/.facet/llm-providers.json
export LLM_DEFAULT_STORE=$HOME/.facet/llm-default.json
# 续跑不再全局关（tide-interrupted-task-resume A2，2026-12-22）：这里曾 `export
# TIDE_NO_RESUME=1`，一刀切禁掉续跑。它的理由是 init 期死掉的会话 resume 回来只剩
# 半截上下文（12-13 实测 3 轮 opening_only_no_deliverable），但代价是 12-19 08:15
# 重启后 12 张在途卡全开新会话、盘上进度没人认。现改为**逐卡判定**：
# scripts/tide-run-backlog.mjs 的 decideTaskResume（有 session 锚 + 非 init 期死 →
# --resume；否则开新会话并留具名原因）。TIDE_NO_RESUME=1 只保留为**显式逃生门**
# ——要整批强制新会话时才临时导出它，别写回这一行。
# ACP 冷启动在 6-lane 并发下会超 30s 默认（12-13 全队 40+ 例 exit-1 实证；
# 裸适配器探针健康=不是二进制问题，是并发 spawn 慢）。90s 是分级兜底的配置层。
# 12-30 实测 doubao ACP 冷启动+首轮 59s，旧的 30s 默认在每次新进程都判
# "initialize timed out"；适配器默认已抬到 120s（ACP_STARTUP_TIMEOUT_MS_DEFAULT），
# 这里同步到同一口径，避免两套数字互相打脸。
export ACP_STARTUP_TIMEOUT_MS=120000
# 12-15 17:40 豆包高峰排队（用户点问）：峰时模型侧排队 10-15min 吃掉回合预算，
# doubao 回合 20min 死线内干不完 → turn_timeout 18 起（近 6h）。抬到 35min
# （排队 + 干活都装得下；burn-detection 仍保底——零进度照样砍）。claude 不动。
export TIDE_TURN_DEADLINE_MS_DOUBAO=2100000
export TIDE_TURN_DEADLINE_MS_DOUBAO_CDP=2100000
# launchd 默认 soft fd 只有 256（``launchctl limit maxfiles`` 实测）——inspect 的
# board-probe 子进程 + 各 lane 的 socket 一多就 EMFILE（错误形如 kqueue: Too many
# open files，完全不指向 fd 上限）。抬到 65536，子进程全部继承。
ulimit -n 65536 2>/dev/null || true
pgrep -f "$D/archived-recover.sh" >/dev/null || { nohup bash "$D/archived-recover.sh" >> /tmp/archived-recover.out 2>&1 & }
# steel 运行时（12-14 晚重建）：本地 steel 源码跑在 ~/.facet/steel-browser（durable），
# 9223 直供。集群隧道只在本地 steel 缺席时兜底——本地优先（loopback 验收卡需要）。
pgrep -f "steel-browser/api/build/index.js" >/dev/null || { nohup bash "$D/steel-local.sh" >> /tmp/steel-local.log 2>&1 & }
pgrep -f "node facet/index.js" >/dev/null || { nohup bash "$D/local-board.sh" >> /tmp/facet-board-3210.log 2>&1 & }
# 槽位 worker 守护（2026-12-18 01:55 实证）：TIDE_PULL_MODE=1 已开，但没有任何
# 代码负责启动/补足 slot worker——现存 4 个是两天前手动起的孤儿（PPID=1），
# 死一个就永久少一个槽，52 张 ready 卡挤 4 槽。此刻起 launcher 每拍补齐到
# TIDE_SLOT_TARGET 个。坏了/退出的槽位在 15s 内回来。
slot_up() {
  local want=${TIDE_SLOT_TARGET:-12}
  # Exact process-argv match: `pgrep -f tide-slot-worker.mjs` also counted
  # facet-chat prompts that merely mention the path in a file whitelist, so
  # the launcher thought 18 slots were alive while 0 real workers existed.
  local have=$(pgrep -f '[n]ode .*/scripts/tide-slot-worker\.mjs$' | wc -l | tr -d " ")
  while [ "$have" -lt "$want" ]; do
    # 同 supervisor：槽位池限 2 条连接（每槽另有一条 pg-sync 专用连接）+
    # 堆上限 256MB，避免 18 槽把 PG 连接预算和 8GB 内存一起打爆。
    TIDE_SLOT_ID="slot-$((have + 1))" \
    TIDE_PG_POOL_MAX="${TIDE_SLOT_PG_POOL_MAX:-2}" \
    nohup node --max-old-space-size="${TIDE_SLOT_HEAP_MB:-256}" "$CODE_ROOT/scripts/tide-slot-worker.mjs" >> /tmp/pull-slots.log 2>&1 &
    have=$((have + 1))
  done
}
# 2026-12-20 #41: worker 补员从 launcher 拍里解耦（drive 单拍最多 4×420s，槽位掉到 10 才补）。
# 单实例 supervisor 每 10s 补槽；launcher 重启时先收掉旧 supervisor 再起新的，避免旧代码常驻。
if [ "${TIDE_SLOT_SUPERVISOR:-1}" != "0" ]; then
  if [ -f "$D/slot-supervisor.pid" ]; then
    old_sup=$(cat "$D/slot-supervisor.pid" 2>/dev/null || true)
    if [ -n "$old_sup" ] && kill -0 "$old_sup" 2>/dev/null && ps -p "$old_sup" -o command= 2>/dev/null | grep -q 'tide-slot-supervisor\.sh'; then
      kill "$old_sup" 2>/dev/null || true
      # 旧版 supervisor 的 sleep 10 不可打断，TERM trap 要等当前 sleep 返回；
      # 必须等到进程真的退出（或成 zombie）再起新进程，否则新进程看到旧 pid 还活着会直接 exit 0。
      for _i in $(seq 1 60); do
        ps -p "$old_sup" -o stat= 2>/dev/null | grep -q '^ *Z' && break
        kill -0 "$old_sup" 2>/dev/null || break
        sleep 0.2
      done
      if kill -0 "$old_sup" 2>/dev/null && ! ps -p "$old_sup" -o stat= 2>/dev/null | grep -q '^ *Z'; then
        kill -9 "$old_sup" 2>/dev/null || true
      fi
      wait "$old_sup" 2>/dev/null || true
    fi
  fi
  ( exec bash "$CODE_ROOT/scripts/tide-slot-supervisor.sh" ) >> /tmp/tide-slot-supervisor.log 2>&1 &
fi
# Fast Sprint supervisor (2026-12-27): a long-lived mode-aware supervisor that
# keeps one `facet sprint loop` alive in mode=sprint and idles in mode=tide.
#
# 2027-01-02 事故修复：以前这里每次 launcher 启动都无条件杀掉旧 supervisor 再
# 起新 release 的 supervisor；而 launcher 在 runtime 切 current 后又会 exec
# 新 release。于是每次自动切版/launchd 重起都会打断正在跑 18 个 ACP 会话的
# sprint（旧版 startup sweep 还会删掉 orphan worktree）。现在：
#   - 同一 release 的存活 supervisor：原样保留（keep）
#   - 跨 release 但 sprint 仍活跃（心跳 phase=running + live runner）：推迟
#     替换（defer），旧 supervisor 继续带完当前 sprint
#   - sprint 排空后下一个 tick 才终止旧 supervisor 并拉起当前 release 的
#     supervisor（replace）
# 判定逻辑在 scripts/tide-sprint-supervisor-guard.mjs，有独立单测。
sprint_supervisor_ensure() {
  [ "${TIDE_SPRINT_SUPERVISOR:-1}" != "0" ] || return 0
  local pidfile="$D/sprint-supervisor.pid"
  local old="" action=""
  [ -f "$pidfile" ] && old=$(cat "$pidfile" 2>/dev/null || true)
  action=$(node "$CODE_ROOT/scripts/tide-sprint-supervisor-guard.mjs" decide \
    --pid "${old:-0}" \
    --script "$CODE_ROOT/scripts/tide-sprint-supervisor.mjs" \
    --dispatch-dir "$D" 2>/dev/null || true)
  if [ -z "$action" ]; then
    if [ -n "$old" ] && kill -0 "$old" 2>/dev/null; then action="keep"; else action="spawn"; fi
  fi
  case "$action" in
    keep)
      rm -f "$D/sprint-supervisor-defer-release" 2>/dev/null || true
      return 0
      ;;
    defer)
      local marker="$D/sprint-supervisor-defer-release"
      if [ "$(cat "$marker" 2>/dev/null || true)" != "$CODE_ROOT" ]; then
        printf '%s\n' "$CODE_ROOT" > "$marker" 2>/dev/null || true
        echo "$(date -u +%FT%TZ) tide-launch: sprint busy — keeping supervisor pid=${old:-?} on its current release instead of switching to $CODE_ROOT" >> /tmp/tide-drive.log
      fi
      return 0
      ;;
    replace|spawn)
      if [ "$action" = "replace" ] && [ -n "$old" ] && kill -0 "$old" 2>/dev/null; then
        kill "$old" 2>/dev/null || true
        for _i in $(seq 1 60); do
          ps -p "$old" -o stat= 2>/dev/null | grep -q '^ *Z' && break
          kill -0 "$old" 2>/dev/null || break
          sleep 0.2
        done
        if kill -0 "$old" 2>/dev/null && ! ps -p "$old" -o stat= 2>/dev/null | grep -q '^ *Z'; then
          kill -9 "$old" 2>/dev/null || true
        fi
        wait "$old" 2>/dev/null || true
      fi
      rm -f "$D/sprint-supervisor-defer-release" 2>/dev/null || true
      ( exec node "$CODE_ROOT/scripts/tide-sprint-supervisor.mjs" ) >> /tmp/tide-sprint-supervisor.log 2>&1 &
      ;;
  esac
}
sprint_supervisor_ensure
TICK=0
# 低频维护段（12-15 07:5x b7）：旧布局失败在「串行 tick 被单个 drive 子进程拖死」
# ——一个 drive 跑 10.6min，后面 mirror sync/land-sweep/archive 全被堵，快照断了
# 54min。现改为：drive 族每步 timeout 兜底；维护项独立后台段（每秒自旋、
# 时间戳节流、重入锁），与主泵完全解耦——drive 再慢也不影响快照泵。
DRIVE_CAP=${TIDE_DRIVE_CAP:-420}
# 心跳（tide-pump-heartbeat-and-versioned-launcher 1.1）：每越过一个阻塞段写一次
# epoch ms。2026-12-19 的事故是「进程活着、一拍没动 82 分钟」——KeepAlive 查不出
# 这种形态，只能靠这个时间戳 + scripts/probe-pump-heartbeat.mjs 的定时读者。
# 为什么不在循环首尾各写一次就够：一拍墙钟可以是 150-420s（drive 段可跑满
# DRIVE_CAP），只在拍首写会让健康泵被判 stale。所以**每个有界段之后都补一拍**，
# 让「心跳陈旧」等价于「某个 timeout 没生效 / 循环卡在无界调用」——那才是要报的。
# ⚠ macOS 的 BSD date 不认 %N（会打出字面 "N"），先验纯数字再落盘，否则走 python3。
hb_beat() {
  local t
  t=$(date +%s%3N 2>/dev/null)
  case "$t" in
    *[!0-9]*|"") t=$(python3 -c 'import time;print(int(time.time()*1000))' 2>/dev/null) ;;
  esac
  [ -n "$t" ] && printf '%s\n' "$t" > "$D/pump.heartbeat"
}
MAINT_STAMP=$D/maintenance.last-run
mkdir -p "$D/locks"
maint_due() { # $1=名字 $2=间隔秒
  local f="$MAINT_STAMP.$1"
  local now=$(date +%s)
  local last=$(cat "$f" 2>/dev/null || echo 0)
  [ $((now - last)) -ge "$2" ]
}
maint_run() { # $1=名字 $2=命令——带时间戳与重入锁，绝不并发自我重叠
  maint_due "$1" "${3:-300}" || return 0
  local lock="$D/locks/$1.lock"
  mkdir "$lock" 2>/dev/null || { [ -d "$lock" ] && [ $(( $(date +%s) - $(stat -f %m "$lock" 2>/dev/null || echo 0) )) -gt 1800 ] && rmdir "$lock" 2>/dev/null; return 0; }
  date +%s > "$MAINT_STAMP.$1"
  ( eval "$2" >> /tmp/tide-maint.log 2>&1; rmdir "$lock" 2>/dev/null ) &
}
while true; do
  cd "$REPO" || exit 1
  # 2026-12-28 runtime release 自刷新：activation 切换 current 后，本拍边界 re-exec
  # 到新 release 的 launcher（不打断正在收尾的子进程；旧 release 由 runtime 的
  # prune 守卫按进程 argv 识别保留，见 facet-runtime.mjs）。
  if [ -n "${FACET_RELEASE_DIR:-}" ]; then
    _cur=$(readlink "$HOME/.facet/runtime/current" 2>/dev/null || true)
    if [ -n "$_cur" ] && [ -d "$_cur" ]; then
      _cur=$(cd "$_cur" 2>/dev/null && pwd -P || echo "$_cur")
      if [ "$_cur" != "$FACET_RELEASE_DIR" ] && [ -f "$_cur/scripts/tide-launch.sh" ]; then
        echo "tide launcher: active release changed $(basename "$FACET_RELEASE_DIR") -> $(basename "$_cur") — re-exec at tick $TICK" >> /tmp/tide-drive.log
        export FACET_RELEASE_DIR="$_cur"
        export FACET_WEB_DIST="$_cur/facet/web/dist"
        export FACET_PACKS_DIR="$_cur/packs"
        export FACET_PROFILES_DIR="$_cur/capability-profiles"
        export FACET_BUILD_SHA="$(basename "$_cur")"
        export TIDE_CODE_ROOT="$_cur"
        export TIDE_FACET_CLI="$_cur/facet/cli/facet.js"
        exec /bin/bash "$_cur/scripts/tide-launch.sh"
      fi
    fi
  fi
  MODE=$(pump_mode)
  export TIDE_LAUNCH_TICK=$TICK
  # 启动后端自证（2026-12-19）：泵走 SQLite 还是 PG 必须能从日志读出来，不能靠猜。
  # 第一拍打印一次。macOS 的 `ps eww` 读不到别的进程环境，所以只能由进程自己说。
  if [ "$TICK" = "0" ]; then
    _bk=sqlite
    [ -n "${TIDE_PG_HOST:-}" ] && [ -n "${TIDE_PG_DATABASE:-}" ] && _bk=postgres
    echo "tide launcher: backend=$_bk mode=$(pump_mode) dev-mode=$(dev_mode) TIDE_PG_HOST=${TIDE_PG_HOST:-<unset>} TIDE_PG_PORT=${TIDE_PG_PORT:-<unset>} TIDE_PG_DATABASE=${TIDE_PG_DATABASE:-<unset>} TIDE_PG_USER=${TIDE_PG_USER:-<unset>}" >> /tmp/tide-drive.log
  fi
  # 心跳（tide-pump-heartbeat-and-versioned-launcher 1.1）：拍首也写一次。
  hb_beat
  # 每拍核对 sprint supervisor：同 release 保活；跨 release 只在 sprint 排空后替换。
  sprint_supervisor_ensure
  # facet CLI 自愈（2026-12-21 20:36 复发第二次）：全局包是扁平发布形状——bin 指向
  # dist/facet.js，但全局安装不带 dist/（只在包内自带 tgz 里）。任何一次全局重装/清理
  # 抹掉 dist/ 后，每条 lane 的 facet chat 都会在 claim 后 50-640ms 内 spawn ENOENT
  # 死掉——泵看起来在派活（每轮 17-18 launch），实际零产出，波次 3 分钟被强关回收。
  # 检测成本一次 test -f；修复=从包内 tgz 解回。
  if [ ! -f /opt/homebrew/lib/node_modules/@finddatatechnology/facet/dist/facet.js ]; then
    _fb=/opt/homebrew/lib/node_modules/@finddatatechnology/facet # // absolute-ok: machine-local launchd daemon
    if [ -f "$_fb/finddatatechnology-facet-0.5.5.tgz" ]; then
      ( cd "$_fb" && tar xzf finddatatechnology-facet-0.5.5.tgz --include='package/dist/*' \
        && rm -rf dist.tmp && mv package/dist dist.tmp \
        && rm -rf dist && mv dist.tmp dist ) >> /tmp/tide-facet-cli-heal.log 2>&1
      echo "facet-cli-heal $(date +%FT%T) dist restored, facet --version rc=$(/opt/homebrew/bin/facet --version >/dev/null 2>&1; echo $?)" >> /tmp/tide-facet-cli-heal.log
    fi
  fi
  # 槽位面：由独立 tide-slot-supervisor.sh 每 10s 补齐（#41），不再依赖本循环拍首。
  # 维护段本体（节流值：镜像 20min / land-sweep 5min / 归档 12min / 看板 20min / 证据 60min）
  maint_run mirror  "bash /Users/chengsishi/finddata/scripts/paas_ci_mirror_sync.sh" 1200  # // absolute-ok: machine-local launchd daemon; these paths ARE the deployment fact
  maint_run landscape "bash \"$D/land-sweep.sh\"" 300
  if [ "$MODE" = "tide" ]; then
    maint_run archive "TIDE_ARCHIVE_REPO=\"$REPO\" node \"$CODE_ROOT/scripts/tide-archive-sweep.mjs\" --apply; timeout 60 git push gitee HEAD:integrate/tide -q 2>/dev/null; timeout 60 git push gitee HEAD:main -q 2>/dev/null" 720
  fi
  # 看板快照同步（tide-board-sync.sh：把本地 SQLite 整库 scp 到 PG 节点）已停用：
  # 台账权威源切到共享 PG（TIDE_PG_*），生产 facet 直连 PG，不再整文件回灌 SQLite。
  # 开关 TIDE_BOARD_SYNC_ENABLED=1 可临时恢复（旧 SQLite 回灌路径，慎开）。
  [ "${TIDE_BOARD_SYNC_ENABLED:-0}" = "1" ] && maint_run boardsync "bash \"$D/tide-board-sync.sh\"" 1200
  # ci-wait 全景（~30min 一拍）：27 等快照 vs 41 真缺口分开报，真缺口落 log 有读者
  maint_run ciwait "node \"$CODE_ROOT/scripts/probe-ci-wait-panorama.mjs\"" 1800
  # steel port-forward 自愈（~5min 一拍）：regate 的浏览器证据必须来自集群 steel
  # （本地 fallback 的证据不算）。pf 断了就重起；19223 已在 CLUSTER_STEEL_URLS 里。
  maint_run steelpf "pgrep -f 'port-forward svc/steel' >/dev/null || (nohup kubectl --context cheap -n fd-prod port-forward svc/steel 19223:9223 >/tmp/steel-pf.log 2>&1 &)" 300
  maint_run evidence  "bash \"$D/tide-evidence-sync.sh\"" 3600
  # .land-* 残留 worktree 清理（13:15 b7 实捕：steward 前滚用 `worktree add <path> main`，
  # 任一残留在场就堵住后续所有前滚——merge 卡静默留 ready）。残留即 828c27a04
  # detached、无进程占用的孤儿；先 prune 再强删。
  maint_run landleaks "cd /Users/chengsishi/finddata/paas-tide && git worktree prune; for w in \$(git worktree list | grep -oE '^/Users/chengsishi/finddata/\\.land-[^ ]+'); do git worktree remove \"\$w\" --force 2>/dev/null; done" 600  # // absolute-ok: machine-local launchd daemon; these paths ARE the deployment fact
  # 本机磁盘闸 + 车道工作树 GC（2026-12-16，用户「磁盘满的时候会自动处理吗」）：
  # 水位 ≥85% 才动手，只回收「已归档/已消失 + 无活 lane + 产物全在 main」的
  # worktree —— 宁可留着，不可删未收集产物。低于阈值只报告。
  # 2026-12-23 16:48 事故：旧写法 `cd 部署树 && node scripts/tide-worktree-gc.mjs`——部署树
  # 可能落后 main 多时（实测缺 7 个活跃 change），GC 的 openspec/changes 看的是部署树工作
  # 目录 → facet-observability-metrics 的 lane 树被当「change gone」删掉，正在跑的 steward
  # 回合 spawn facet chat cwd 不存在 → ENOENT。改从泵树（$REPO，12 分钟内同步 gitee/main）跑，
  # 且脚本自身已改为以 gitee/main 的树判定活跃/归档。
  # tide-worktree-ownership 1.4（2026-12-26）：drive 工作树不再由旧 GC 按名字/分支批删；
  # 只回收登记表里 retire_requested 且所有权/合入/台账/进程/静默期/归档全过的 managed 树。
  # 旧 GC 保留其余纯函数与下面 zombie-only 坏树清理。
  maint_run worktreegc "cd \"\$REPO\" && node \"$CODE_ROOT/scripts/tide-worktree-maintenance.mjs\" --apply >> /tmp/tide-worktree-maintenance.log 2>&1" 3600
  # quarantine 坏树回收（2026-12-22 巡检实测 25 个 /tmp/zombie-wt-* 堆到 3.5G，从未有 janitor）。
  # 只删命名匹配、≥30 分钟、且没有任何活进程 cwd 在里面的目录；每 10 分钟一次。
  maint_run zombiegc "cd \"\$REPO\" && node \"$CODE_ROOT/scripts/tide-worktree-gc.mjs\" --zombie-only --apply >> /tmp/tide-zombie-gc.log 2>&1" 600
  # 交付完整性闸（2026-12-16 普查）：done 卡白名单代码文件必须最终在 main——
  # collector 漏搬/交付没提交曾积累到 34 个 change；每日一次具名列出待救项。
  # 交付完整性闸（2026-12-16 用户「经常发生就该机制化」）：探测 → 多来源抢救
  # → 跑测试验证 → 按 change 提交。五例收编不完整（norm-injection/findings-loop/
  # image-gate/split-facet-repo/ci-reader-tiering）后的闭环。
  # 2026-12-17 03:2x：--apply 暂改 dry-run。两夜事故都是这条自动通道把死 lane
  # 的 wip 测试/整文件倒灌进 main（778bc6a5e 回滚一波、03:17 又重灌 10 个测试，
  # edd65ba35 撤掉并根修工具）。新语义（只点名/依赖缺失整条拒）未经人审前，
  # 自动通道只探测：待救项具名进日志，收编由 collector/人按 lane 增量做。
  maint_run deliveredrescue "cd \"$REPO\" && node \"$CODE_ROOT/scripts/tide-rescue-missing-deliveries.mjs\" >> /tmp/tide-delivered-rescue.log 2>&1" 21600
  # 公网面探针（2026-12-16 机制化）：paper 5xx 39 小时、cms 容器未启动、
  # ops-console ImagePullBackOff 16h 都没被发现——缺「公网域名 5xx」与
  # 「pod 重启次数」这两个面的读者。每小时一次。
  maint_run publicfaces "FD_CADDYFILE=/Users/chengsishi/finddata/fd-infra-deploy/edge/Caddyfile node \"$CODE_ROOT/scripts/probe-public-faces.mjs\" >> /tmp/tide-public-faces.log 2>&1" 3600  # // absolute-ok: machine-local launchd daemon; this sibling Caddyfile path is the deployment fact
  # 主树代码就是执行面本身：main 有修复而主树没跟上时，整个泵跑旧码
  # （12-13 两例：模型修复/自己 drive 修复都曾「在 main 不在跑」）。
  # 每 50 拍（~12min）ff-only 一次；有本地脏改动或分叉就安静跳过。
  if [ "$((TICK % 50))" = "0" ]; then
    # 12-16 13:20 实锤：主树被切到 integrate/tide（领先 main 一个提交），
    # ff-only 每轮静默失败 → 泵跑了 40 分钟非 main 码。失败必须具名。
    # 2026-12-21：专属树只归泵所有，脏/分叉一律硬重置到 gitee/main（不再 ff-only
    # 静默跳过）。共享主树（有人工作）仍走 ff-only、失败只报名不动手。
    if [ "$REPO" = "$SHARED_REPO" ]; then
      if timeout 60 git fetch gitee "+refs/heads/main:refs/remotes/gitee/main" -q 2>/dev/null && git merge --ff-only refs/remotes/gitee/main -q >/dev/null 2>&1; then :;
      else echo "tide launcher: ⚠ 主树 ff-only 失败（branch=$(git -C "$REPO" branch --show-current 2>/dev/null)）——泵在跑非 main 码" >> /tmp/tide-drive.log; fi
    else
      _landing_synced=0
      for _try in 1 2 3; do
        if timeout 60 git -C "$REPO" fetch gitee "+refs/heads/main:refs/remotes/gitee/main" -q 2>/dev/null && timeout 60 git -C "$REPO" reset --hard refs/remotes/gitee/main -q >/dev/null 2>&1; then _landing_synced=1; break; fi
        sleep 2
      done
      if [ "$_landing_synced" = 1 ]; then :;
      else echo "tide launcher: ⚠ 落仓 $REPO 同步 refs/remotes/gitee/main 失败（重试 3 次）——继续跑当前码" >> /tmp/tide-drive.log; fi
    fi
  fi
  if [ "$MODE" = "tide" ]; then
    # 流水线主泵：每拍补满空槽（free 由 maxLive/target/budget 共同裁决，drive 自己算）
    # 12-15 16:30（用户点问「为什么在排队，槽位没满」）：每轮名额 10 < 候选 20+，
    # 目标链被判 ranked-beyond-top-10 排不上——名额不该是瓶颈（槽位 24、常空 15+）。
    # 提到 20；空转 rework 候选由「领卡即退」自耗，不占真槽。
    timeout "$DRIVE_CAP" node "$CODE_ROOT/scripts/tide.mjs" drive --limit 20 >> /tmp/tide-drive.log 2>&1
    hb_beat
    # ignition（~5min 一拍）：零台账行的 plan 文件点火
    if [ "$((TICK % 20))" = "0" ]; then
      timeout "$DRIVE_CAP" node "$CODE_ROOT/scripts/tide.mjs" drive --first-dispatch --limit 3 >> /tmp/tide-drive.log 2>&1
      hb_beat
    fi
    # steward（~2min 一拍）：可合 change 的收编
    if [ "$((TICK % 8))" = "0" ]; then
      timeout "$DRIVE_CAP" node "$CODE_ROOT/scripts/tide.mjs" drive --steward --limit 2 >> /tmp/tide-drive.log 2>&1
      hb_beat
    fi
    # rework（12-15 06:15 起 ~1min 一拍）：BLOCK 判词回流实施岗
    if [ "$((TICK % 4))" = "0" ]; then
      # 12-14 12:40：61 张 acceptance 卡排队而 rework 每拍只发 2（40/h 上限），
      # 槽位空转 9-16 个。提到 6（120/h）与池并行度对齐；admit 的并发/窗闸仍兜底。
      # 12-15 05:05 用户点问后复测：46 张 blocked review/verify 积压、rework 轮
      # free=12 却只发 6——瓶颈是 limit 不是槽位（同 12:40 形态在更高量级重演）。
      # 提到 10；admit 闸不变。
      # 12-15 06:15 用户再点：「修打回的优先级应该更高才对」。现状主轮发新活
      # 每 15s、rework 修旧活每 3min——修旧节奏反比发新慢 12 倍，与
      # MODE_RANK(rework=0 最前) 的语义相反。拍频 %12→%4（~1min 一拍）。
      # 机制层（主轮混排 rework candidates）走 tide change 另立。
      # 12-16 19:20 用户点问「返修为什么这么慢」：实测每轮 5 launch / 220 skip /
      # free=11~20——名额 limit 10 绑死了发射数（ sliceRound 的 cap=min(limit,free)），
      # 44 张 blocked 里 18 张 tree_unchanged 因此永锁（树不变因为返修从未发生）。
      # 放开到 24 与槽位对齐；rework 份额改 0.7（返修优先于新派）。
      timeout "$DRIVE_CAP" env TIDE_REWORK_SLICE_SHARE=0.7 node "$CODE_ROOT/scripts/tide.mjs" drive --rework --limit 24 >> /tmp/tide-drive.log 2>&1
      hb_beat
    fi
  else
    hb_beat
  fi
  # CI 快照泵/归档泵/land-sweep 已移入上方维护段（12-15 解耦）。
  # 蓝图产线（~2h 一拍，用户 2026-12-14：「大量蓝图没有被补齐」）：缺口>0 时起
  # 提案岗回合，每拍 2 个领域。缺口清零后自停（不空烧）。
  # 提案泵（用户 2026-12-18「change 的建立现在是自动的吧」「对应的岗位的 agent 建」
  # ——恢复自动立案：launcher 带 TIDE_PROPOSER_ENABLED=1，每 2h 一拍，提案岗
  # 按 drive 的 gaps/depthGaps/storyGaps 读数自建 change 骨架；缺口清零自停。
  # 12-16 的暂停裁决（先消化存量）已被 12-18 的「推进到完全处理」取代。）
  #
  # 2026-12-19 泵停摆根因（第三层）：这一行曾是**同步**调用且无 timeout。提案岗
  # guard 卡开着 --force-redo（只重一次 fork），`tide-run-backlog` 会跑满整个
  # 90min 回合预算；while 循环被它整个按停，期间一次 drive 都不跑（实测 01:47
  # 重启后 drive log 沉默 55min，pull-plan 冻在 00:21，62 张 ready 无计划可领）。
  # 两个放大器：
  #   ① `[ $((TICK % 480)) = 0 ]` 在 TICK=0 时必真 ⇒ **每次重启第一拍就点火**，
  #      而它是阻塞的 ⇒ 「重启泵」这个修复动作本身会把泵冻住 90min（观察到的
  #      「重启后还是不动」就是它）；② 无 timeout ⇒ 回合跑完前不可能让出。
  # 现在改成与 maint_run 同形的纪律：**时间戳节流 + 重入锁 + 后台 + timeout**，
  # 与主泵完全解耦——提案岗再慢也不影响 drive 节拍。
  # 2026-12-26（tide-proposer-sweep）：隔拍判决搬进 scripts/tide-proposer-round.sh
  # （闸 → 回合 → 点火）。launcher 只保留 maint_run 的节流/后台/重入锁/timeout；
  # 空 gaps 拍不再无条件起一个没有 change 目录的提案回合。
  if [ "$MODE" = "tide" ] && [ "${TIDE_PROPOSER_ENABLED:-0}" = "1" ]; then
    maint_run proposer "bash \"$CODE_ROOT/scripts/tide-proposer-round.sh\" \"$REPO\"" 7200
  fi
  # 调度岗巡检（~1h 一拍）：判断层巡检是岗位的活，脚本只按点唤醒
  # 同上（2026-12-19 第三层根因）：也曾是同步 + TICK%240==0（TICK=0 必真）⇒
  # 重启后第一拍就阻塞。改后台 + timeout；throttle 3600s。
  if [ "$MODE" = "tide" ] && [ "$(sqlite3 ~/.facet/tide.db "SELECT COUNT(*) FROM task_ledger WHERE task_id='bl-tide-dispatcher-inspection--1.1'" 2>/dev/null)" = "1" ]; then
    maint_run dispatchinspect "timeout \"\${TIDE_DISPATCH_INSPECT_CAP:-1800}\" node \"$CODE_ROOT/scripts/tide-run-backlog.mjs\" --changes tide-dispatcher-inspection --role dispatcher --harness claude --fleet inspect-\$(date +%m%d%H) --repo \"$REPO\" --cwd \"$REPO\" --allow-in-flight --force-redo bl-tide-dispatcher-inspection--1.1" 3600
  fi
  # 运维岗常设巡检（tide-operator-patrol）：3600s 节流唤醒一轮角色卡，主动管理线上事务（不等来卡）
  [ "$MODE" = "tide" ] && maint_run operatorpatrol "timeout \"\${TIDE_OPERATOR_PATROL_CAP:-1200}\" node \"$CODE_ROOT/scripts/tide-run-backlog.mjs\" --changes tide-operator-patrol --role operator --harness claude --fleet patrol-\$(date +%m%d%H) --repo \"$REPO\" --cwd \"$REPO\" --allow-in-flight --force-redo bl-tide-operator-patrol--1.1" 3600
  # 合并队列调度轮（2026-12-24 tide-merge-queue-wiring 1.1）：tide-merge-queue.mjs 的引擎
  # 此前**没有任何调用点**——实测 PG task_events 里 merge_queue.% 0 条，merge_backlog_hours
  # 617.5h / landing_wait_p90 2596min 只是越涨越高。这一拍把它接进真实调度面：自动发现
  # landing-ready change（非 merge 卡全 done + merge 卡还开着）→ per-change preview
  # （rebase 到 main + 快照 + 该 change 自己声明的验收命令）→ 全绿原子落 main（提交带 changeId）
  # → push gitee main；红/超时只退该批并写具名 merge_queue.*（写在 bl-<change>--merge 上，
  # `node scripts/tide.mjs events bl-<change>--merge` 可读）。判官默认 acceptance（跑真命令），
  # 也可 TIDE_PREVIEW_JUDGE=cmd + TIDE_PREVIEW_JUDGE_CMD；没判官时 CLI 具名拒绝、不假绿。
  # 落 main 的 worktree 归队列自己所有（TIDE_MERGE_QUEUE_MAIN_WT，缺省 $HOME/finddata/.mq-land-main），
  # 绝不落共享主树。--max 3 + timeout 兜底：一轮处理多张候选提升吞吐，仍短于 maint_run 30min 重入锁。
  if [ "$MODE" = "tide" ]; then
    maint_run mergequeue "cd \"\$REPO\" && TIDE_PREVIEW_JUDGE=\"\${TIDE_PREVIEW_JUDGE:-acceptance}\" TIDE_MERGE_QUEUE_MAIN_WT=\"\${TIDE_MERGE_QUEUE_MAIN_WT:-\$HOME/finddata/.mq-land-main}\" timeout \"\${TIDE_MERGE_QUEUE_CAP:-1500}\" node \"$CODE_ROOT/scripts/tide.mjs\" merge-queue --run --max \"\${TIDE_MERGE_QUEUE_MAX:-3}\" --push \"\${TIDE_MERGE_QUEUE_PUSH_REMOTE:-gitee}\" >> /tmp/tide-merge-queue.log 2>&1" 600
  fi

  TICK=$((TICK + 1))
  sleep 15
done
