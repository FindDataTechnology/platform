# 泵执行树接线（clean pump tree）与回滚

> 2026-12-19 实测裁定。解决「机制已入 main，但运行中的泵跑主树旧代码」的形态：
> `probe-pump-heartbeat --drift` 报
> `BEHIND — 执行树 <old> 与 gitee/main@<new> 不同步；缺关键文件 lib/harness-ladder.js`。

## 为什么需要这套

主树 `~/finddata/paas-tide` 是**多会话共用**的。并行会话的在途改动（几十个脏文件、
本地分叉提交）会让启动器的 `git merge --ff-only gitee/main` 静默失败——
泵继续跑旧代码，而 `probe-pump-heartbeat` 的判活四态只报 `alive`。
（plan 里记着同样的坑：「主树代码就是执行面本身」；2026-12-16 实锤过一次。）

不选「stash → 合并 → unstash」的原因：会动别人未提交的工作（当日实测 120 个脏文件、
其中 `wave-ledger.js` 18 分钟前还在被改），风险高于收益。

## 接线（三条，全在 ~/.facet 与 launchd，不碰主树）

1. **干净执行树**：一个 git worktree，分支 `tide-pump-clean` 跟踪 `gitee/main`：

   ```bash
   # 已存在：/Users/chengsishi/finddata/paas-tide-harness-doubao-wt
   git -C <wt> fetch gitee main && git -C <wt> merge --ff-only gitee/main
   ```

   内容 = gitee/main 最新（含 `lib/harness-ladder.js`）。启动器每 50 拍仍会做
   ff-only，分叉时它会在 `/tmp/tide-drive.log` 具名报「泵在跑非 main 码」。

2. **启动器副本**（`~/.facet/dispatch/tide-launch-clean.sh`）：仓内
   `scripts/tide-launch.sh` 的副本，只改 `REPO=` 一行指向该 worktree。
   其余逻辑一行不动——改泵逻辑仍走仓内真源。

   ```bash
   WT=/Users/chengsishi/finddata/paas-tide-harness-doubao-wt
   sed "s#^REPO=.*#REPO=$WT#" "$WT/scripts/tide-launch.sh" \
     > ~/.facet/dispatch/tide-launch-clean.sh && chmod +x ~/.facet/dispatch/tide-launch-clean.sh
   ```

3. **独立 launchd 服务**（`~/Library/LaunchAgents/cloud.finddata.tide-dispatch-clean.plist`）：
   `ProgramArguments` 指向上面那份副本；日志落 `/tmp/tide-dispatch-clean.{log,err.log}`。
   原 `cloud.finddata.tide-dispatch.plist` **原样保留**（回滚面）。

   ```bash
   launchctl bootout   gui/$(id -u)/cloud.finddata.tide-dispatch 2>/dev/null || true
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/cloud.finddata.tide-dispatch-clean.plist
   launchctl list | grep tide-dispatch          # 期望：<pid> 0 cloud.finddata.tide-dispatch-clean
   ```

## 判据（每次切换后必须看到）

```bash
# 1) 执行树与 main 同步
TIDE_DRIVE_REPO=<wt> node scripts/probe-pump-heartbeat.mjs --drift   # 期望 in-sync, exit 0
# 2) 泵在拍、槽位补齐
launchctl list | grep tide-dispatch-clean     # pid 非 '-'，第二列 0
pgrep -f tide-slot-worker.mjs | wc -l         # > 0
# 3) 不再有条目被故事闸拒（看新服务的 stderr，不看历史累积的 pull-slots.log）
grep -c story_exemption_invalid /tmp/tide-dispatch-clean.err.log     # 期望 0
# 4) 新 claim 的两账一致（claim 的 agent 必须 = backlog-<session_budget.agent>）
#    SELECT ... FROM task_events e JOIN session_budget b ... （见 change notes）
```

## 回滚（一条命令换回主树）

```bash
launchctl bootout gui/$(id -u)/cloud.finddata.tide-dispatch-clean
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/cloud.finddata.tide-dispatch.plist
```

`tide-launch-clean.sh` 与 clean plist 留着不删（下次主树再被占时复用）。

## 长期裁决（2026-12-19）

- **主树由并行会话自行收敛**：不 reset、不 stash 别人的在途工作。主树收敛后，
  可以 bootout clean 服务、bootstrap 原服务切回（回滚命令即切换命令）。
- **在收敛之前，干净 worktree 是泵的长期执行树**。它跟踪 `gitee/main`，主树落后
  不影响机制生效；代价是多一棵树占盘、以及「改泵逻辑要记得它也是执行面」
  （已入仓的 `scripts/tide-launch.sh` 仍是唯一真源）。
- 这条接线本身**未入仓**（在 `~/.facet` 与 launchd 里），所以本文档是它的
  唯一记录；改动时同步改这里。

## 2026-12-19 07:08 补记：旧泵被 KeepAlive 复活，已彻底移出

实况：`launchctl bootout` 之后旧服务被 KeepAlive 重新拉起过（实测 pid 19068，
06:56:29 启动、跑主树旧代码），与 clean 泵 50751 并存 → 双泵派发、旧代码重新接管。
`bootout` 只是卸载当前会话，plist 还在 `~/Library/LaunchAgents/` 就会在下次
登录/重启被重新加载。

处置（可恢复）：

```bash
mkdir -p ~/.facet/dispatch/disabled-plists
mv ~/Library/LaunchAgents/cloud.finddata.tide-dispatch.plist \
   ~/.facet/dispatch/disabled-plists/cloud.finddata.tide-dispatch.plist.$(date +%Y%m%d-%H%M%S)
```

现状：`LaunchAgents` 只剩 `cloud.finddata.tide-dispatch-clean.plist`；
`launchctl list | grep tide-dispatch` 只有 clean 一条。恢复旧泵时把备份 plist
mv 回 `LaunchAgents` 再 bootstrap（命令见「回滚」）。

## 长期执行树裁决（2026-12-19，记录在仓）

1. **主树 `~/finddata/paas-tide` 由并行会话自行收敛**：不 reset、不 stash 别人的
   在途工作；它落后/分叉期间不承担泵的执行面。
2. **收敛前，`tide-pump-clean` worktree 是泵的唯一执行树**（`REPO=` 指它的
   `tide-launch-clean.sh` + clean plist）。它跟踪 `gitee/main`，机制面永远最新。
3. 主树收敛后，把 clean 服务 bootout、备份 plist 放回并 bootstrap 即回到主树
   （一条命令的事）；**是否切回由人拍板**，不自动切换——避免两套执行面来回抢。
4. 任何时刻只允许**一个**泵服务在跑：切换前后都看
   `launchctl list | grep tide-dispatch`，出现两条即双泵事故。

## 判据口径：复用段 worker 的卡以回填行为准

一张卡走 `segment_worker.card`（复用已有段 worker）时**不会**产生独立的新 session
行，而是在 `startTask` 里回填一行：

- `session_budget` 新行 `agent` = 卡级 harness（2026-12-19 修复前写死 NULL）；
- `task_events(kind='session.budget_backfill').detail.agent` 同步记同一个名字。

所以对账时**不能**用「claim 时刻最近的 session 行」——那会取到空值或别的卡。
正确口径（两条任取其一，二者应当一致）：

```sql
-- (a) 新起 worker 的卡
SELECT e.task_id, json_extract(e.detail,'$.agent') AS claim_agent, b.agent AS session_agent
FROM task_events e JOIN session_budget b
  ON b.task_id = e.task_id AND b.closed_at IS NULL
WHERE e.kind='task.claimed';

-- (b) 复用段 worker 的卡：读回填事件
SELECT task_id, json_extract(detail,'$.agent') AS backfill_agent
FROM task_events WHERE kind='session.budget_backfill';
```
