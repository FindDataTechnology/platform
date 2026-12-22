# 第五十一轮（2026-12-22）实施记录：重派复跑 + 判据变异复证

- 波次: `backlog-1797932193219-bqcpfa`
- 分支: `drive/blueprint-authoring-skills`
- 基线（派单）: `844160764a09627ac1cbc5070de19f25e3e5de52`
- 工作树: `/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`（独立 lane worktree，`git rev-parse HEAD` == 基线，`git branch --show-current` == `drive/blueprint-authoring-skills`）
- 活 pack: `../fleet-packs` HEAD `f7d0b81`，manifest sha256 前 12 位 `e57562dab337`
- 结论: **零功能 diff**。change 的代码任务（1.1–2.25 全部实现面）与 3.1 均已在基线；本轮为复跑取证 + 判据变异复证，未改 `server/tide-topology.js`（变异后 `cp` 原样还原，`cmp` 一致）。

## 0. 派单树与真实树不一致（重要事实，报回调度岗）

派单写的仓库根是 `/Users/chengsishi/finddata/paas-tide-pump-wt`，而**该目录当前 checkout 在 `ba79d49507`（detached HEAD，archive-sweep 的提交线）**，且 `git merge-base --is-ancestor 844160764a HEAD` → false（基线不是它的祖先）；两棵树对同一批文件的差异是 2915 行（`server/tide-topology.js` +176、`test.js` +411、50 份 round 记录等）。若在该共享树上改动，等于把 50 轮的实现面整体回退。

按 `tide-repo-discipline` ⑤「从远端 main 开独立 worktree，绝不改共享工作树」，本轮在**专用 lane worktree**（`…-drive-blueprint-authoring-skills-wt`）作业：它的 HEAD 恰为派单基线 `844160764a`、分支恰为 `drive/blueprint-authoring-skills`，且 `openspec context --json` 的 `root.path` 就指向它。共享树未做任何读写改动。

## 1. 复跑（命令 + 真实输出）

| 判官 | 命令 | 输出 |
|---|---|---|
| strict | `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid`；`RC=0` |
| openspec 根 | `openspec context --json` | `root: /Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`（判的是本树） |
| 受影响单文件 | `node --test server/tide-topology.test.js` | `tests 34 / pass 34 / fail 0 / skipped 0` |
| 探针 + 覆盖闸 | `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=13 pass=13 fail=0`；`blueprint-authoring-skills=10/10 covered`、`tide-proposer-recon=3/3 covered`；`coverage=OK`；`RC=0` |
| 车道闸 | `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| delta 场景计数 | `grep -c "#### Scenario:" specs/<cap>/spec.md` | `blueprint-authoring-skills` = 10，`tide-proposer-recon` = 3（与探针 `10/10`、`3/3` 一致） |

探针头部点名的判定对象：`packs root = /Users/chengsishi/finddata/fleet-packs (exists=true)`、`pack sha256 = e57562dab337`、`TIDE_MEMORY_SERVER=fd-memory`。

关键判官在位（`grep -n` 输出）：`server/tide-topology.js:144`（proposer duty face 的 `blueprint_drafts_list`）、`:440`（蓝图叶挂错 server 判红）、`:451`（记忆义务按 server 收窄）。

## 2. 判据不是装饰（红对照，`criterion-must-fire-on-real-data`）

1. `cp server/tide-topology.js /tmp/tt-backup-round51.js`
2. 把 `server/tide-topology.js:451` 的 `if (server === TIDE_MEMORY_SERVER) {` 改为 `if (true) {`（前置校验匹配数 == 1 才写，`git diff --numstat` → `1 1`，即只动这一行）
3. 红：
   - `node --test --test-name-pattern="memory duty is pinned|server-scoped duty|blueprint leaf on any server" server/tide-topology.test.js` → `tests 3 / pass 2 / fail 1`；`✖ pack: the memory duty is pinned to fd-memory — the blueprint server is never booked for memory tools`；`actual` 恰为 `role 'tide-proposer' must keep 'memory_query'` 与 `… 'memory_read_page'`（误打到 `blueprint-author`），位置 `server/tide-topology.test.js:188`
   - 探针 → `FAIL  R3S1  第二 server 的叶不被记忆义务误判`，`scenarios=13 pass=12 fail=1`
4. 还原：`cp /tmp/tt-backup-round51.js server/tide-topology.js` → `cmp` 后 `RESTORED_IDENTICAL`；`git status --short server/tide-topology.js` 输出为空
5. 绿：同两条命令回到 `tests 3 / pass 3 / fail 0` 与 `scenarios=13 pass=13 fail=0` / `coverage=OK`

结论：R3S1 的收窄不是装饰——放宽到「所有 server」即刻红，还原即绿。

## 3. 未做（不勾，如实登记）

- **3.2 端到端真机演练**：`BLOCKED(needs-environment)`。五步（brainstorm 产草稿 → 构造师分段落盘 → 技能作者补 `skills[]` → 装配岗三支柱与提审 → proposer 立账引用）都要活的舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` 与 owner 批准面）；本机 8GB、无在跑舰队会话。解除条件 = 在有运行中舰队会话的机器上按五步跑一遍、证据链落 `notes/`。本轮**不伪造**演练证据。
- **3.3 归档**：归主理人（合并后、先备份 `openspec/specs`）；本岗走 `openspec archive` 通道，不手改正式规格目录。

## 4. 残余（登记事实，不自行拍板）

- **R2 `fetch` 历史回退**：`openspec/specs/tide-proposer-recon/spec.md` 仍要求 proposer 工具面含 `fetch`，代码自 `b3fb81cf6` 起无该叶；属该 change 的后续提案，本簇不越界。
- **R3/R4 读者面（未闭环）**：`server/tide-topology.test.js:18` 声明 workspace-only；`scripts/unit-shard.mjs` 在 workspace 缺失时把该文件整文件从分片摘掉（公开 CI 零执行）；`validateTideTopology` 无生产 importer。按 `closed-loop-must-have-probe-and-reader`：探针 = 套件用例 + `probe-scenarios.mjs`，读者只在 workspace 车道；**公开 CI 侧读者为零** → 只报「未闭环」，不升格措辞。
- **R5 双份记录**：根 openspec 的同一 change 仍是在途总账；归档顺序 = 根先、本仓后。
- **R12 清单缺席的记账形状**：代码只记 `TIDE_ROLE_MCP_TOOLS_WIDEN`（不额外记 REQUIRED），delta 的 R2 S4 THEN 与探针已按此对齐；是否升格为 REQUIRED 属契约变更，需提案岗裁决。

## 5. 工作树脏文件（非本簇，不碰、不 add）

`git status --short` 六项：`.facet-acp-sessions.json`、`openspec/changes/blueprint-authoring-skills/notes/verify.md`（验证岗改写）、`openspec/changes/platform-data-migration-cheap5/tasks.md`（别簇）、`notes/verify-1797931581932.md`、`notes/verify-20261222-172646.md`（验证岗产物）、`scripts/test-tide-watch-cursor.mjs`（另一在途 change）。本轮只写本文件与 `tasks.md` 的执行记录行。

## 6. 本轮未提交

按本轮规则（`Do NOT git commit`），提交由 Tide 门结算，只结算白名单内文件；本轮未 `git add`、未合并 main、未动共享工作树。
