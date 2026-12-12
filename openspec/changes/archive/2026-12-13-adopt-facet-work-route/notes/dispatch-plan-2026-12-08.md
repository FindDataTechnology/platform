# 派单拆解：adopt-facet-work-route 的 18 项（2026-12-08）

> 只做拆解与前置判定，不含实现改动。证据一律指向 worktree
> `/Users/chengsishi/finddata/paas-facet-work`（分支 `integrate/facet-work`）。

## 0. 先校正一个前提：不是 0/18

主 checkout `/Users/chengsishi/finddata/paas` 与 `gitee/main` 上看到的 0/18，是因为
**这个 change 及其实现整条都在 `integrate/facet-work`，还没进 main**：

    $ git -C /Users/chengsishi/finddata/paas-facet-work rev-list --left-right --count gitee/main...HEAD
    0	3
    $ git show gitee/main:openspec/changes/adopt-facet-work-route/tasks.md
    fatal: path '…' does not exist in 'gitee/main'
    $ grep -c "^- \[x\]" openspec/changes/adopt-facet-work-route/tasks.md   # 工作区
    16
    $ grep -c "^- \[ \]"  openspec/changes/adopt-facet-work-route/tasks.md
    2

三个提交分别是 `8369f2e05`（内核第五路由）、`add8d6dba`（cell 接线/导入/切换）、
`965a34db9`（重放与记录水合）。本地校验今天重跑过：

    $ node --test test/facet-work-cell.test.mjs              → 10 pass / 0 fail
    $ node --test test/facet-work-cell-integration.test.mjs  → 3 pass / 0 fail
    $ openspec validate adopt-facet-work-route --strict      → Change 'adopt-facet-work-route' is valid

所以真正的空白不是「18 项没开工」，而是「16 项做完了没合入 + 2 项卡在时间窗与删旧」。
下表的「现状」列按工作区真实状态标注，而不是按 main 上的空壳。

## 1. 18 项分组表

依赖列的图例：
- **K**＝依赖根仓 `facet-work-route`（现 23/27，剩 7.1、7.2、8.1、9.1）
- **R**＝依赖 registry 发 `@finddatatechnology/facet-kernel@0.2.0`
- **L**＝纯本地可做（只碰 paas 仓，不依赖发版、不依赖时间窗）
- **W**＝依赖真实时间窗

| 项 | 内容 | 现状 | 依赖 | 可派单动作 |
| --- | --- | --- | --- | --- |
| 1.1 | cell 启动建 work 引擎 + bindings 表 | 已完成 `add8d6dba`（`server/facet-work-cell.js:186/216/265`） | K:1.1,2.1,6.1 ✓ · L | 只待合入，不需重做 |
| 1.2 | cell 内单一 driver，`tick(now)`，SIGTERM 干净退出 | 已完成（`:508/523/529`，`cron.js:79`） | K:3.3,6.1 ✓ · L | 同上 |
| 1.3 | 建/改任务只写 binding，不写 status/next_run | 已完成（`task-engine.js:295`、`:545`） | K:2.4 ✓ · L | 同上 |
| 2.1 | jobs.json 导入器（dry-run + apply，幂等键 id+createdAt） | 已完成（`:426`；752 条 → 450/302/0） | K:3.2 ✓ · L | 同上；线上快照已留 `notes/jobs-import-2026-12-08.json` |
| 2.2 | 状态映射常量 + 读面标签闭集 | 已完成（`:29`、`:89`；752 条 `unmapped:0`） | K:2.4 ✓ · L | 同上 |
| 2.3 | 存量表达式/时区/上限/补跑逐条对拍清单 | 已完成（`accepted:450`，`rejected:0`，无静默丢弃） | K:3.1,3.2 ✓ · L | 同上 |
| 3.1 | WS `cron_*` 调 work API | 已完成（`ws.js:1171/1224`，`cron.js:908/1147`） | K:1.1 ✓ · L | 同上 |
| 3.2 | REST `/api/cron` 与 cell 内 MCP 同一 API，子不写 jobs.json | 已完成（`routes/cron.js` 全走 `cron.*`，`cron-mcp.js` 无 fs） | K:1.1 ✓ · L | 同上 |
| 3.3 | 任务中心 / 流转面读同一状态源 | 已完成（`cron.js:1280-1294`、`toReadLabel`） | K:2.4 ✓ · L | 同上 |
| 4.1 | 单 cell 切换清单（冻结→快照→导入→driver→对账） | 已完成（`scripts/facet-work-cutover.mjs`，3 条演练） | K:6.1 ✓ · L | 同上 |
| 4.2 | 回滚演练（停 driver、恢复快照、旧引擎可触发） | 已完成（`rollback` 留 `pre-rollback-*`、移 `work.rollback-*`） | L | 同上 |
| **4.3** | **其余 cell 灰度并各对账一周** | **未开（BLOCKED）** | **W（一周/ cell）· K:7.2（单时钟实证）· R（若目标 cell 走 npm 而非 monorepo）** | 唯一需要「真实时间」的项；先做 7.2 再开灰度 |
| 5.1 | fleet-reconcile 写内核节奏声明 + 一岗一条去重 | 已完成（`fleet-reconcile.js:217-244/257/264`） | K:3.1 ✓ · L | 同上 |
| 5.2 | 舰队补跑/错窗对拍（2×周期、6h 下限、kill switch） | 已完成（`cadenceInputFromJob`；24/24 存量用例 pass） | K:3.3 ✓ · L | 同上 |
| **6.1** | **删 node-schedule 与 jobs.json 写链、移除 `FACET_WORK_ENABLED`** | **未开（BLOCKED）** | **4.3 全部 cell + 回滚窗口关闭 · L（代码侧）** | 4.3 之后才能动；现在删等于拆掉回滚路 |
| 6.2 | `CONTEXT.md` 词条指回 work 路由 | 已完成（`CONTEXT.md:169-185`） | K:9.3 ✓ · L | 同上 |
| 7.1 | `openspec validate --strict` | 已完成（今天复跑 valid） | L | — |
| 7.2 | 受影响单测记录（56/56） | 已完成（`test/facet-work-*.test.mjs`） | L | — |

统计：**L 类 16 项（全部已实现）· W 类 1 项（4.3）· W+L 1 项（6.1）· 直接依赖 R 的 0 项**。

## 2. registry 0.2.0 到底卡谁

18 项里没有一项直接依赖发版：壹座是 monorepo 内相对路径消费内核

    $ grep -n "facet-kernel" server/facet-work-cell.js
    25:} from "../packages/facet-kernel/src/index.js";

发版只在两个**间接**位置出现：

1. 根仓 `facet-work-route` 的 7.1（在屏蔽壹座域名与进程的机器上从公开包安装 → 全链跑通）——
   这一条没发版做不了，属根仓，不属本 change。
2. 4.3 灰度时，如果目标 cell 是独立部署、按 `package.json` 装内核而不是同仓相对路径，
   就要先有 0.2.0 在 registry 上。若目标 cell 与 monorepo 同源，这条依赖不存在。

判定：**发 0.2.0 不是本 change 的前置，是 4.3 的部署形态前置 + 根仓 7.1 的硬前置**。

## 3. 可派单的三包

按「现在就能并行、互不冲突」切，不是按编号切：

- **包 A（1 个 agent，半天）合入与复验**：把 `integrate/facet-work` 的三个提交推到 gitee
  并复跑 10+3 与 56 套件，整理成一份合并说明。产出：推送记录 + 测试数字。前置：无。
  **这一包不做，其余讨论都建立在 main 上的空壳之上。**
- **包 B（1 个 agent，需排期）4.3 灰度**：先补根仓 7.2 的单时钟实证（两进程同排期只一条触发），
  再按 cell 逐个开 `FACET_WORK_ENABLED=1`，每 cell 留一周触发对账。前置：包 A 合入；
  目标 cell 的部署形态确定（决定要不要等 0.2.0 发版）。
- **包 C（1 个 agent，4.3 之后）6.1 删旧**：删 `cron.js` 的 node-schedule 分支、`task-engine.js`
  的 `saveTasks()` 旧写链、`FACET_WORK_ENABLED` 开关，并把 5.x/2.x 的 flag-off 断言改成常态断言。
  前置：4.3 全部 cell 完成 + 回滚窗口关闭。

若确实要从 0/18 重做（不推荐，会与 `integrate/facet-work` 上已验证的实现冲突），
按依赖切四组即可：G1＝1.1–1.3（K 已全绿，纯本地）；G2＝2.1–2.3（依赖 K:3.1/3.2 的节奏对拍，纯本地）；
G3＝3.1–3.3、5.1–5.2（纯本地）；G4＝4.1–4.3、6.1–6.2、7.1–7.2（4.x 含时间窗，6.1 在 4.3 之后）。

## 4. 前置清单（派单前必须确认）

1. `integrate/facet-work` 是否获准推 gitee 并进入合并队列 —— 否则 16 项完成度对主窗口不可见。
2. 根仓 `facet-work-route` 的 7.2（壹座消费内核、无双时钟）由谁出证据；4.3 的判据依赖它。
3. 灰度目标 cell 清单与其内核消费方式（monorepo 相对路径 / npm 包）—— 决定要不要先发 0.2.0。
4. 4.3 的「一周对账」由谁读、读什么（触发记录表、补跑标记、重复 id 检查）—— 现在只有代码与单 cell 演练。