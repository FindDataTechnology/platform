# Tasks

## 1. 判据与取证（红）

- [x] 1.1 ⑥ tool 目标：`addJob` 要求 prompt 可 `JSON.parse` 成对象（`fix-cell-turn-throughput` 4.1
      的由来），`updateJob` 只校「非空字符串」⇒ 实测把 tool 任务的 prompt 改成
      `just a sentence, not JSON` **被接受**。
- [x] 1.2 ⑦ `maxRuns`：`addJob` 要求循环形态，`updateJob` 只校正整数 ⇒ 实测给单次任务
      `maxRuns: 3` **被接受**（上限永不生效）。
- [x] 1.3 ⑧ `delayMinutes` 与 `when`：`addJob` 两者同给即拒，`updateJob` 只查 `cron`/`interval`
      ⇒ 实测两者同给**被接受**，`when` 被静默覆盖。
- [x] 1.4 撞到更根本的一处：`updateJob` 先 `task.prompt = prompt` 再抛错，而 `task` 是引擎的
      **活记录本体** ⇒ 被拒的编辑留在内存里（实测 `getRecord().prompt` 已是非法文本）。
      「被拒之后原值不变」此前只是 tz 那条校验恰好写在赋值之前，不是被保证的顺序。

## 2. 实现

- [x] 2.1 `delayMinutes` 互斥补 `when`：`delayMinutes is exclusive with cron/when/interval`。
- [x] 2.2 预检段（放在**赋值段之前**）：用预期值算 `prospectiveTargetType` /
      `prospectivePrompt` / `prospectiveRecurring`，再判三条跨字段约束。
- [x] 2.3 每条只在相关输入被改动时才判：`prompt`/`tool` 动了才判 tool 形状；给了 `maxRuns`
      才判形态。存量记录不因无关编辑被拦（与 tz「不改写存量坏值」同纪律）。
- [x] 2.4 不查 `agentCount` 的正性：它是展示标签（`cron.js` 注释写明「human label/count persist
      beside it for list views」），而 UI 可能对非集群任务传 `null`；收紧会误伤一个与执行无关的字段。
      本条是**刻意不修**，不是漏掉。

## 3. 单测（红 + 绿成对）

- [x] 3.1 `scripts/test-cron-form-switch.mjs` → 改名 `scripts/test-cron-update-shape.mjs`，5 条扩到 10 条：
      ① 形态互斥（回归）② interval→when（回归）③ 不许双形态 ④ cron→interval（对照）
      ⑤ 只改 prompt 不动武装时刻（对照）⑥ tool 非 JSON 被拒（红）⑥b 合法 JSON 仍可改（对照）
      ⑦ 单次任务不许设上限（红）⑦b 循环任务可设（对照）⑧ 相对延迟 + 绝对时间被拒（红）。
- [x] 3.2 红证（已实测）：撤掉预检段 ⇒ ⑥⑦⑧ **三条转红**，其余 7 条仍绿。
- [x] 3.3 绿证（已实测）：**10/10 通过**。
- [x] 3.4 回归：`test-cron-*` **84 条**、`test-task-*` + 6 个 fleet 面 **119 条**，全绿。

## 4. 收口

- [x] 4.1 `openspec validate fix-cron-update-shape --strict` 通过。
- [x] 4.2 归档并核对 `Totals`：本 delta 只声明 **1 个 MODIFIED requirement**
      ⇒ 期望 `Totals: + 0, ~ 1, - 0, → 0`。
- [x] 4.3 归档后核对正文：该 requirement 下应有 **12 个 scenario**（前一变更留下的 6 个逐字保留
      + 新增 6 个），并含「produce a record that creation would also accept」与
      「All validation SHALL complete before the stored record is touched」两句。
- [x] 4.4 `openspec validate cron-module --type spec --strict`（本变更触碰的能力）。
- [ ] 4.5 存量数据：线上 1904 条任务里 tool 目标任务与被拒编辑的残留未取数；
      本变更**不改写**任何存量记录。若某条 tool 任务已有非 JSON prompt，它会在**有人编辑它时**
      被拦下——那时应改对，而不是放宽判据。

## 5. 归档实跑读数（2026-11-14）

- `Totals: + 0, ~ 1, - 0, → 0` —— 与 delta 声明的 1 个 MODIFIED requirement 一致。
- 归档后正文核对：该 requirement 下 **12 个 scenario 全在**（前 6 个逐字保留、新增 6 个），
  「creation would also accept」与「before the stored record is touched」各 1 处；
  `cron-module/spec.md` 446 → **474 行**，requirement 数仍 **15**。
- `openspec validate cron-module --type spec --strict` → **valid**。
- 归档前备份：`/tmp/openspec-backup-cronfix2-20261114-225208`（446 行 = 归档前实测行数，
  逐个查目录里有 `cron-module/spec.md`，不用 `ls | tail -1`）。
- 4.5 的读数补一条更根本的：这次真正的收获不是三条判据，而是「**校验必须发生在改动记录之前**」——
  被拒的编辑会留在内存里的活记录上，且不报错、不立刻落盘，只在某次无关 `saveTasks` 时被写下去。
  这条已进正文，也是往后再加编辑面校验时该先看的一句话。

归档豁免：2026-11-19 4.5 是**存量数据普查**（线上 1904 条任务里被拒编辑的残留），本变更明确不改写任何存量记录；普查是一次独立的一次性工作，不属本 change 的交付面。
