# 交接：机制已入 main，运行中的泵仍在主树旧代码

> 2026-12-19。本会话把 multi-harness / multi-agent 机制与三处记账缺陷全部修完并推送，
> 但**运行中的泵没有加载它们**。原因与出口都记在这里，下一次接手不用重新调查。

## 已入 gitee/main、可核验

| 内容 | 提交/文件 |
|---|---|
| harness 阶梯单一真源（换人/批默认/各级缺省全派生） | `lib/harness-ladder.js` + `lib/harness-ladder.test.js`（8 条） |
| 11 处 harness 字面量清零；tiered 只定死线 | `ffa9ecd92`；待派卡中 tiered 定 harness = 0 |
| multi-agent：agent 声明 > rolePref，共用同一 ladder | `test-agent-harness-layer` 16/16 |
| claim 的 agent 跟卡级 harness（两账不分叉） | `030703009`；`tide-harness-accounting` 9/9（含反例） |
| 复用段 worker 回填账面并记 agent | `b8a9f89e2`；`lib/wave-ledger.test.js` 32/32（含 2 反例） |
| 泵陈旧度探针 `--drift` | `73762033f`；`scripts/test-probe-pump-drift.mjs` 6/6 |
| 32 个存量豁免理由规范化（解除派发阻塞） | `6f0e7256f`，33/33 合规 |
| openspec / 蓝图 | `multi-harness-ladder` strict 通过；`us-tide-card-harness-routing` 双向登记 + A4 |

合计 9 套测试 156 条 + wave-ledger 32 条全绿。

## 未完成：泵跑的是主树旧代码

```
检查时刻（2026-12-19 08:2x）：
  主树 HEAD  e752589b4     ← 泵在这里跑
  gitee/main 569fc7985     ← 修复都在这里
  left-right 11 本地 / 29 远端（分叉）
  lib/harness-ladder.js    MISSING
  ensureBudgetRowOn 接线   0
  脏文件                   123（并行会话在途）
  运行中的启动器           /Users/chengsishi/finddata/paas-tide/scripts/tide-launch.sh
```

判据（切换后必看）：

```bash
node scripts/probe-pump-heartbeat.mjs --drift     # 期望 in-sync
ls lib/harness-ladder.js                          # 必须存在
grep -c ensureBudgetRowOn scripts/tide-run-backlog.mjs   # 必须 ≥1
```

## 为什么不能由本会话直接收敛

1. **主树被并行会话实时修改**（123 个脏文件，最近提交分钟级）。规则：不在脏树上
   rebase/reset、不 stash 别人的在途工作。
2. **clean-worktree 方案已被并行会话否决**：`~/.facet/dispatch/tide-launch-clean.sh`
   现在是 thin shell，第 14 行 `exec .../paas-tide/scripts/tide-launch.sh`，文件头注释
   明确说「把 REPO 指向一个跑旧代码的 worktree……正是本 change 要消灭的形态」。
   所以「泵指向干净树」与并行会话的裁决相反，不应单方面推进。

## 两条出口（择一，需人拍板）

**A. 等主树收敛（尊重并行会话裁决，推荐）**

并行会话把在途改动提交/推送，主树 `git merge --ff-only gitee/main` 跟上后，泵
（主树启动器）自动加载新代码。届时按上面三条判据核验即可，无需其他操作。

**B. 恢复干净执行树（覆盖并行会话的决定）**

```bash
WT=/Users/chengsishi/finddata/paas-tide-harness-doubao-wt
git -C $WT fetch gitee main && git -C $WT merge --ff-only gitee/main
# 把 tide-launch-clean.sh 改回独立副本（不是 exec 转发）：
sed "s#^REPO=.*#REPO=$WT#" "$WT/scripts/tide-launch.sh" > ~/.facet/dispatch/tide-launch-clean.sh
launchctl bootout gui/$(id -u)/cloud.finddata.tide-dispatch 2>/dev/null
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/cloud.finddata.tide-dispatch-clean.plist
pgrep -fl tide-launch           # 只应看到 tide-launch-clean.sh
```

代价：多一棵树占盘；且与并行会话的设计意图冲突，需要先达成一致。

## 附：已排除的两个误报

- `bl-crawl-capability-portable--1.2` 曾判 MISMATCH：它走 `segment_worker.card`，
  没有独立 session 行，判据应读 `session.budget_backfill.detail.agent`（已写入
  `pump-execution-tree.md`）。
- `bl-shared-change` 曾显示 `open_row_agent=(none)`：它是段内第 1 张卡（`card:1`），
  session 行 07:39:14 开、07:39:28 关（interrupted→ready），`closed_at IS NULL`
  自然查不到；其 agent 实为 `claude`，账是齐的。

## 附：07:25 被写回的旧 plist

`~/Library/LaunchAgents/cloud.finddata.tide-dispatch.plist` 在 07:08 被移入
`~/.facet/dispatch/disabled-plists/` 后，于 07:25 重新出现（181 字节，与 2386 字节
的 removed 备份不同）——是并行会话按出口 A 把主树服务重新装回的。这与「泵跑主树」
一致，不再视为事故。
