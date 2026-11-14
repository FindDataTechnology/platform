# Tasks: add-ciyuan-roster-refresh

> 本单目前到「提案 + 规格」为止。实现要等两项裁决（节奏、落点）——它们都改变运维面，
> 不能靠猜。下面的实现任务写成「已定形状、未实现」，方便裁决后直接开工。

## 1. 提案（本单内完成）

- [ ] 1.1 `proposal.md`：Why 带三处实测（线上名册 13 / discovery 17 / serving 85–88 / 无自动入口）、
  What Changes、Capabilities、Impact——验证：四节齐备且每个数字可复现
- [ ] 1.2 `specs/ciyuan-roster-refresh/spec.md`：三条 Requirement（必须探测 / 不缩减 / 频率可配且串行），
  每条 2 个 Scenario——验证：`openspec validate add-ciyuan-roster-refresh --strict` exit=0

## 2. 待裁（不替用户决定）

> **2026-11-14 实测后建议：本单降级——不做定时刷新。** 用该 provider 自己的 key 量到
> 「不在名册的 68 个里约 7% 可新增（≈5 个）」、而「名册 13 个里 8 活 5 死（已标记为
> upstream_down，只是 43 天没重探）」。收益（约 5 个模型 + 新鲜时间戳）与代价
> （229s/轮、88 请求、新的运维面）不成比例。建议改为：需要时手工点一次同步；
> 若还要做，只做「名册不可用项 + 探测年龄」的可见提示。详见 proposal 末节。

- [ ] 2.1 **节奏**：每日一次（推荐）/ 每小时 / 仅启动时一次。
  判据已到手：一轮约 229s、88 个请求、金额可忽略，且约一半时间在等 503 ⇒ **不建议小时级**
- [ ] 2.2 **落点**：进程内 timer（无新对象，随重启复位）/ 集群 CronJob 打端点（可观测，属 GitOps 面）。
  判据：若选 CronJob，需在 `fd-infra-deploy` 新增对象，届时按发布协定排期
- [ ] 2.3 裁决后回写本节，并把 3.x 的实现任务展开成可执行条目

## 3. 实现（裁决后）

- [x] 3.1 量一轮全量探测的耗时与请求数（`serving` 条 1-token），写进 proposal 的 Impact——**2026-11-14 已量**：8 个 20.8s（2597ms/次），外推 88 个 ≈ 229s / 88 请求；控制组 `deepseek-v4.1-flash`、`glm-5.3-flash` 判 `serving`（探测本身正常）。另量到**不在名册的 75 个里约 29% 能新增**（抽样 14：down 7 / not_chat 2 / serving 4 / error 1）⇒ 预期新增 ≈ 20 个，不是 72
- [ ] 3.2 触发点接入既有管线（`planSyncProbeSet` → `classifyModels` → `reconcileRoster`），
  复用 `syncInFlight` 串行语义——验证：上一轮未结束时本轮跳过并留日志
- [ ] 3.3 失败语义：快照不可用/探测全失败 ⇒ 名册与 `discovery` 保持上一轮值——验证：注入 503 后名册字节不变
- [ ] 3.4 开关：关闭时不产生任何周期性上游请求——验证：关掉后跑一个周期，上游请求数 = 0
- [ ] 3.5 测试：三条 Requirement 各自的 Scenario 至少一条自动化用例
- [ ] 3.6 真机验收：刷新后 `/data/llm-providers.json` 的 `models` 数 ≥ `serving` 与实际可调的交集，
  且模型选择器里出现新增模型

## 4. 已知边界（本单不解决）

- 名册刷新只解决「壹座看得见词元的模型」；**用户自己的词元 key 能看到哪些**仍由该 key 的
  分组决定（`serving` 是 key 作用域的，见 memory `serving-is-key-scoped-…`）。
  两者混为一谈会得出「刷新没生效」的错误结论。

## 5. 探测年龄可见（后备项，2026-11-14 已做）

- [x] 5.1 `ProviderCard` 增加摘要行 `llm-discovery-age`：上次探测时间 + 不可用条数；
      超过 7 天标 `data-stale="true"` 并给「可能已过期」文案；从未探测显示「从未探测」而不是「0 天前」
      ——验证：`e2e/llm-model-sync.spec.js` 5/5 通过（断言 `data-stale="false"`、含 unavailable）
- [x] 5.2 `ModelList` 的 serving 徽标 tooltip 也带上年龄（原先只有非 serving 带）——
      否则 43 天前的判定与今天的长得一模一样（proposal 三次测量里第 ③ 条的成因）
- [x] 5.3 顺带修掉一处真 bug：`ProviderCard` 里那份 `relativeTime` 把「几小时」渲染成「几天」
      （`hrs < 24` 那支返回 `${hrs}d ago`）；已删掉这份拷贝、改为从 `ModelList` 引入同一实现，
      两份拷贝分叉本身也一并消除——验证：`check:locales` / `typecheck` / biome 全绿
