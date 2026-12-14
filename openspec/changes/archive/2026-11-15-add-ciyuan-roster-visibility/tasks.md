# Tasks: add-ciyuan-roster-visibility

> 原名 `add-ciyuan-roster-refresh`。三次实测后「定时刷新」这条方向撤回（见 proposal），
> 保留的只有已交付的「探测年龄可见」。本单不再有待裁项。

## 1. 提案与规格（已完成）

- [x] 1.1 `proposal.md`：Why 带三处实测（线上名册 13 / discovery 17 / serving 85–88 / 无自动入口），
  并逐轮记录三次测量如何把「建定时刷新」这条方向下修到撤回——验证：四节齐备，每个数字有出处
- [x] 1.2 `specs/ciyuan-roster-visibility/spec.md`：一条 Requirement（探测年龄 MUST 可见）、
  5 个 Scenario——验证：`openspec validate add-ciyuan-roster-visibility --strict` exit=0

## 2. 方向裁决（已定，不建）

- [x] 2.1 **节奏**：不设。一轮全量探测 229s / 88 请求、约一半在等 503，而按 provider 自己的 key
  只能新增约 5 个模型 ⇒ 不建定时刷新，保留手工「同步」按钮（既有路径，零新代码）
- [x] 2.2 **落点**：不新增任何作业（集群 CronJob / 进程内 timer 都不加）
- [x] 2.3 回写：上述两条写进 proposal 的「原提案的方向（已撤回）」，3.x 的实现任务随之删除

## 3. 已撤回的实现任务（不实施）

- [x] 3.1 定时触发点接入 `planSyncProbeSet` → `classifyModels` → `reconcileRoster` — 撤回
- [x] 3.2 失败语义 / 开关 / 「上一轮未结束则跳过」 — 撤回（手工路径的语义已由既有实现覆盖）——裁决即结论
- [x] 3.3 量一轮全量探测的耗时与请求数 —— **2026-11-14 已量**：8 个 20.8s（2597ms/次），
  外推 88 个 ≈ 229s / 88 请求；控制组 `deepseek-v4.1-flash`、`glm-5.3-flash` 判 `serving`
  ⇒ 这条数字是 2.1 裁决的依据，保留

## 4. 交付：探测年龄可见

- [x] 4.1 `ProviderCard` 增加摘要行 `llm-discovery-age`：上次探测时间 + 不可用条数；
  超过 7 天标 `data-stale="true"` 并给「可能已过期」文案；从未探测显示「从未探测」
  ——验证：`e2e/llm-model-sync.spec.js` 通过（断言 `data-stale="false"`、含 unavailable 文案）
- [x] 4.2 `ModelList` 的 serving 徽标 tooltip 也带年龄（原先只有非 serving 带）——
  否则 43 天前的判定与今天的长得一模一样。**该条无专门用例**：`e2e` 未断言 tooltip 文本，
  只由类型检查与人工核对覆盖
- [x] 4.3 顺带修真 bug：`ProviderCard` 那份 `relativeTime` 把「几小时」渲染成「几天」；
  已删掉拷贝、改从 `ModelList` 引入同一实现（两份拷贝分叉一并消除）
  ——验证：`check:locales` / `typecheck` / biome 全绿
- [x] 4.4 提交并推主线：`70ccad166`（gitee/main）

## 5. 已知边界（本单不解决）

- 名册刷新只解决「壹座看得见词元的模型」；**用户自己的词元 key 能看到哪些**仍由该 key 的分组决定
  （`serving` 是 key 作用域的）。两者混为一谈会得出「刷新没生效」的错误结论。
- 上产时机：`70ccad166` 在 main 上，需等下一次 main → 发布线（`release/*` / `converge-*`）合流才进生产片。
  2026-11-15 核对：在役片 `sha-bb912d4`（base `9fa2f7cfe`）**不含**这笔，main 领先发布线 18 笔（其中 1 笔是本单）。
