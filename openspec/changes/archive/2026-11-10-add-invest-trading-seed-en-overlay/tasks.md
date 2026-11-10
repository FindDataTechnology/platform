# Tasks — add-invest-trading-seed-en-overlay

## 1. 摸口径（以 golden 为准）

- [x] 1.1 确认红点位置与断言原文
  - 实证：`test-official-locale-gate.mjs:93` → `i18n.en overlay missing`
- [x] 1.2 找同族 golden 并比对表结构
  - 实证：`invest-morning-fleet.seed.json` 的 `i18n.en` = `{name, description, agents}`；
    其余 5 个 seed 同形；`fleet-architect.seed.json` 无 `fleet` 段（闸跳过）
- [x] 1.3 确认目标缺什么（差异清单）
  - 实证：目标 `i18n: null`；缺 `name` / `description` / 4 个 `agents.*.name`；
    `notes`/`guide`/`skills` zh 未声明 ⇒ 不要求；`fleet.i18n.en` 已完整
- [x] 1.4 确认英译口径（避免同文件两套英名）
  - 实证：`fleet.i18n.en.name`=`Investment Research & Trading Squad`，
    members: research=Research / portfolio=Portfolio construction /
    execute=Execution (paper) / review=Post-close review / risk=Risk control

## 2. 补 overlay

- [x] 2.1 在 seed 增加 `i18n.en`：`name` / `description`（zh 全文完整英译）/ `agents.*.name` ×4
- [x] 2.2 **纠一处误判**：先前写"fleet.i18n.en 已完整"是错的——补完 manifest 级 overlay 后闸又红，
      逐条枚举发现 **12 个 KPI label 全缺**（5 个成员的 title 都在，label 一个没有）：
      research rating_count/top_subject、portfolio portfolio_key/weight_count/cash_floor、
      execute order_count/blocked_reason、review pending_total/settled/not_due、
      risk blocked_count/escalated
  - 修法：按 zh 语义逐条英译，风格对齐 golden（人类可读名词短语、首字母大写、不加句号）

## 3. 验

- [x] 3.1 `node --test scripts/test-official-locale-gate.mjs` → **5/5 绿**（该文件共 5 条）
- [x] 3.2 反向验证 ×2：删 `agents.trade-execute.name` → 红（点名该键）；删
      `fleet.i18n.en.members.research.kpiSlots.rating_count` → 红（点名该键）；还原后 5/5
- [x] 3.3 全量对账 conc 2 → 4520 条 / **0 红**
