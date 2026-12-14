# Tasks

## 1. 取证

- [x] 1.1 读 `finishExecution` 的换会话判据：`if (!ok && isContextOverflowError(t.error))`
      —— 对 error 文本做正则（`CONTEXT_OVERFLOW_RE`，5 个英文短语）。
- [x] 1.2 读执行器侧：`contextPressureDetail`（`server/cron-runner.js:675`）产出
      `{ kind, contextPressure: true, overflow?: true, …token 事实 }`；`kind` 区分
      `context_overflow` 与 `turn_budget_exceeded`。
- [x] 1.3 量词确认：`contextPressure` 两种压力都为真，**只有 `overflow` 是真溢出** ⇒
      判据取 `detail.overflow`，不能取 `contextPressure`。

## 2. 实现

- [x] 2.1 catch 转发 `err.detail.overflow` → `contextOverflow`、`err.detail.contextPressure` → `contextPressure`。
- [x] 2.2 换会话判定：`result?.contextOverflow === true || isContextOverflowError(t.error)`
      —— 结构化优先、正则回退（回退必须留：跨进程/老路径只有 message）。
- [x] 2.3 history 行增加 `contextPressure: true`（与 `softStop` 同一理由：早停要说得出原因）。

## 3. 单测（红 + 绿成对）

- [x] 3.1 新增 `scripts/test-cron-overflow-rotation.mjs`，五臂：
      ① 结构化溢出（文本里没有任何溢出词）⇒ 换会话（**回归守卫**）；
      ② 只有文本的溢出 ⇒ 仍换（回退保留，**对照**）；
      ③ 压缩压力（`contextPressure: true` 但无 `overflow`）⇒ **不换**（**回归守卫**，防止两条判据被混成一条）；
      ④ 行上记 `contextPressure`；⑤ 普通失败既不换也不标（对照）。
- [x] 3.2 红证（已实测，修前）：①④ 红、②③⑤ 绿（3 过 2 败）。
- [x] 3.3 绿证（已实测，修后）：**5/5**；`test-cron-*` + `test-task-*` 全量 **137 条** 0 失败。

## 4. 收口

- [x] 4.1 `openspec validate fix-overflow-rotation-reads-the-verdict --strict` 通过。
- [x] 4.2 归档并核对 `Totals`：实测 **`+ 0, ~ 1, - 0, → 0`** —— 与 delta 声明的 1 个 MODIFIED 一致。
      （这次照抄打印值、不预写。上一轮我把第四列当累计数预写成 `→ 1`，实际是 `→ 0`。）
- [x] 4.3 归档后核对正文：该 requirement 下应有 **8 个 scenario**（原 5 个逐字保留 + 新 3 个），
      且含「Decisions that follow from a stop reason SHALL also read the structured verdict」
      与「SHALL NOT be conflated」两句；`cron-module` 的 requirement 数仍 **16**。
- [x] 4.4 `openspec validate cron-module --type spec --strict`。
- [ ] 4.5 存量数据：线上 1904 条任务里有多少条是「压缩压力早停」未取数；本变更不改写任何存量记录。

## 5. 归档实跑读数（2026-11-14）

- `Totals: + 0, ~ 1, - 0, → 0`；正文 502 → **518 行**，requirement 数仍 **16**，该 requirement 下 **8 个 scenario**
  （原 5 个逐字保留 + 新 3 个），「SHALL NOT be conflated」与「also read the structured verdict」各 1 处。
- `openspec validate cron-module --type spec --strict` → **valid**。
- 归档前备份 `/tmp/openspec-backup-cronfix4-20261114-233602`（502 行 = 归档前实测行数）。

归档豁免：2026-11-19 4.5 同为存量普查（有多少条是「压缩压力早停」），本变更不改写任何存量记录，普查属独立的一次性工作。
