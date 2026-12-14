---
story: none
story_exempt_reason: "harness 分层选择=调度机制面（产能与成本路由），产品故事由 tide 蓝图另行承接"
---
# Proposal: add-harness-tiering

## Why（数据）

- **doubao 小时窗实测打满（2026-12-13 查 `~/.facet/tide.db`，读 24h 窗口）**：
  `doubao` 近 24h 开启 511 个 session、`claude` 281 个（claude 份额 35.5%）；
  逐小时统计里 **7/24 小时 doubao ≥28 次**（上限 30/h，`lib/wave-ledger.js:1162` 注释
  「doubao ≤30 new/hour，claude unlimited」），最高 30/30——窗口确实周期性饱和。
  claude 通道利用率已 >30%（35.5%），memo §B7 的「claude >30%」一侧已达成，
  缺的是 **按卡体量定向**：现在路由只有「窗口满才溢出到 claude」
  （`scripts/tide-drive.mjs:127 harnessForRound`），大卡在窗口未满时照样先走 doubao，
  撞上 20min 死线（`scripts/tide-run-backlog.mjs:2764` `doubao: 20*60*1000` vs
  `claude: 40*60*1000`）。
- **memo §B7 已定修法**：`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md:55-58`
  ——「dispatch 按任务预估体量选 harness：大卡（前端/多文件）优先 claude，小卡优先
  doubao；预估来源=卡 acceptance 条数 + 白名单文件数」。
- **缺席证明（集成线 `integrate/tide`）**：
  ① 卡级 harness 字段已存在且被读（`server/tide-task-plan.js:81 TIDE_CARD_HARNESS_FIELD`、
  `scripts/tide-run-backlog.mjs:2726 const cardHarness = task?.card?.source?.tide?.harness`），
  但 `git grep -n 'tierHarness\|harness-tier\|harnessForCard' integrate/tide -- scripts/ lib/ server/`
  **rc=1 零命中**——没有任何地方按体量**推导** harness；
  ② `tide drive` 每轮只算一个 run 级 `harness`（`scripts/tide-drive.mjs:127,472`），
  整批卡同值，与卡体量无关；
  ③ 现有 69 张 implement 卡里 **只有 10 张显式声明 `harness:`（全是 claude）**，
  59 张未声明、全部落到 run 级默认——手工声明是例外，不是机制。
- **负向对照（会误伤谁）**：按「acceptance≥3 或 files≥4」推 claude，实测 69 张卡中
  **15 张进 claude（21.7%）**，其中 0 张显式声明；其余 54 张 doubao。
  若阈值放到 acc≥2 或 files≥3，claude 扩到 42 张（60.9%）——会把 doubao 产能打到
  富余、claude 成本翻倍反倒失控。所以首版阈值取保守侧（≥3/≥4），并在测试里钉住
  正反两哨：10 张声明卡「声明永远赢」（小卡声明 claude 也走 claude，声明 doubao 的大卡
  也走 doubao），未声明的大卡进 claude、未声明的小卡进 doubao。

## What Changes

1. **纯函数 `tierHarnessForCard({ acceptance, files, declared })`**（新文件
   `scripts/lib/harness-tiering.mjs`，无副作用）：`declared`（卡上 `harness:`）非空即原样返回；
   否则 `acceptance.length >= 3 || files.length >= 4` → `"claude"`，其余 → `"doubao"`。
   阈值与字段名以本 change 的 spec 为准，memo 只给方向。
2. **dispatch 侧接线**：`scripts/tide-run-backlog.mjs` 在计算 `taskHarness` 处
   （现 `:2726-2729`）把「声明 else run 级」改为「声明 else `tierHarnessForCard(卡)`」——
   未声明卡不再继承 run 级 `harness`，而是按体量分层；run 级仍作为 `tierHarnessForCard`
   内部的兜底（两者都缺时）与日志口径。
3. **预算归属跟随生效 harness**：`admitSession` 的 `agent` 与每卡 `turnDeadlineMs`
   （`:3137` `agent: resolvedHarnessName`、`:3196` 死线 fallback）SHALL 用该卡实际
   生效的 harness，而不是 run 级——否则分层后卡跑 claude、预算记 doubao，小时窗统计失真。
4. **drive 日志显式化**：`tide drive` 打印每张卡的 tier 决策
   （`card=<id> acc=<n> files=<m> -> <harness>(declared|tiered)`），使分层可审计。
5. **不做**：不自动发现新 harness、不改 `harnessForRound`（溢出路由保持现状）、
   不引入成本预算——只加「按体量定向」。

## Impact

- 代码面：`scripts/lib/harness-tiering.mjs`（新）、`scripts/test-harness-tiering.mjs`（新）、
  `scripts/tide-run-backlog.mjs`（`taskHarness` 计算、`admitSession` agent、死线 fallback）、
  `scripts/tide-drive.mjs`（日志）。
- 状态面：无 schema 变更；budget 归因从 run 级变卡级——**这是有意的行为变更**，
  读 `session_budget` 的历史统计口径会变，spec 里写明。
- 行为面：未声明卡的 harness 可能每卡不同；已声明卡零变化（声明优先，测试钉住）。
- 基线锚点：本地 HEAD=`444987dd503bd3bfa945b7b2234c8c3397cca550`；集成线
  `integrate/tide`=`33aafb736f1c389f96f29831756d1ad9c451e38e`（本地 HEAD 是其祖先）。
  `origin/main`=`85ee4de47` 落后本工作线，本提案所有代码断言以集成线为准。

## 判据

- `node --test scripts/test-harness-tiering.mjs` rc=0，覆盖：
  ① 声明 claude 的小卡 ⇒ claude；② 声明 doubao 的大卡 ⇒ doubao（声明永远赢）；
  ③ 未声明 acc=3 ⇒ claude；④ 未声明 files=4 ⇒ claude；⑤ 未声明 acc=2&files=3 ⇒ doubao
  （保守阈值负向对照）；⑥ 空卡 ⇒ doubao。
- `node --test server/tide-task-plan.test.js`（既有 plan 解析/卡规格测试）rc=0 不回归。
- `npx openspec validate add-harness-tiering --strict` rc=0。
