# Proposal

## Why

谦面的舰队是「只管不跑」的组织面——它能建、编、管，但**看不到运行态**：待拍板（决策项）恒空、回合/汇报/执行状态全无。这些只在壹座（运行域）才有，而两者是独立进程、独立库。当初的取舍是「谁在跑、跑成什么样，由外部执行方决定并回报」——但**回报通道从未接通**，所以谦面的团队永远是「未接入执行方」的静态空壳，尽管同一个 pack 在壹座可能真有队伍在跑。

关联事实与通道都已就位：两库都以 `(owner_email, 源 pack)` 关联同一支队（facet `source_pack_id` / 壹座 `source_template.packId`）；`RUN_DOMAIN_BASE_URL` + `FACET_INTERNAL_TOKEN` 跨域通道已 live（现用于 trial）。缺的只是**把壹座的运行事实只读地回映到谦面**。

本变更做这件事的**只读**面：让谦面的舰队详情经跨域只读拉取壹座同 `(owner, pack)` 舰队的运行块（待拍板 / 最近回合 / 汇报 / 执行状态），带缓存与诚实降级。**不写回、不派发、不共享库**——「只管不跑」不变，只是把「回报」这半条接通。

## What Changes

- **关联**：谦面按 `(owner_email, source_pack_id)` 在壹座查找对应舰队（壹座按 `sourceTemplate.packId` + owner 匹配）；无 pack 的手动谦面队如实「未接入运行域」。
- **跨域只读拉取**：新增一个 facet 侧客户端，复用 `RUN_DOMAIN_BASE_URL` + `FACET_INTERNAL_TOKEN`，按关联到的壹座舰队 id 拉其 `GET /api/fleets/:id/console`（已是**同一 `ConsoleViewModel` 形状**，facet 正消费它）。带短 TTL 缓存与超时。
- **合并视图**：谦面 `buildFleetConsoleView` 保留自身组织块（team/orchestration），把壹座的**运行块**（`decisions` / `kpi` / `spend` / `stream`，若在）覆盖进来——一份视图模型、两块来源，形状不变（共享渲染器 ConsoleBody 直接渲染）。
- **诚实降级**：`RUN_DOMAIN_BASE_URL` 未配 / 壹座不可达 / 无对应舰队 → 运行块如实 `absent` 并带原因（如 `run_domain_unreachable` / `no_run_domain_fleet`），**绝不**伪造 0 或「运行中」。要留一条真·空态 vs 读不到的区分。
- **只读边界写死**：回映的动作 MUST NOT 写壹座、MUST NOT 派发回合、MUST NOT 在谦面答复决策（那是后续的写回变更）。

## Capabilities

### New Capabilities
- `facet-run-readout`: 谦面按 `(owner, pack)` 关联运行域舰队并只读回映其运行块（待拍板/回合/汇报/执行状态）到同一 ConsoleViewModel 的契约——关联规则、缓存与超时、诚实降级（读不到 ≠ 空、不伪造运行中）、只读边界。

### Modified Capabilities
- `facet-fleet-plane`: 「谦面只组织，不执行」的读面补充——谦面 SHALL 经外部执行方（运行域）回报**只读地**呈现运行态；「未接入执行方」的呈现升级为「已接入但暂不可得 / 有运行时数据」的细分，仍 MUST NOT 显示为自运行。

## Impact

- **代码**：`facet/fleets-routes.js`（`buildFleetConsoleView` 合并运行块；新增按 `(owner,pack)` 跨域解析 + 拉取 console）；新增 `facet/run-domain-client.js`（复用 `RUN_DOMAIN_BASE_URL`/`FACET_INTERNAL_TOKEN`，超时 + 短 TTL 缓存）；`facet/index.js`（注入 run-domain 客户端；未配则该通道 absent 桩）。前端大概率零改（ConsoleBody 已能渲染 decisions/kpi/spend/stream 块）。
- **复用**：壹座 `GET /api/fleets/:id/console` 已返回同一 `ConsoleViewModel`；跨域客户端沿用 `facet/studio.js::createRemoteTrialDeps` 的凭据与形态。
- **不做**（非目标）：不写回（不在谦面答复决策/派发/编辑运行舰队）；不共享库；不改壹座；不搬运行引擎。
- **验收（真数据 + 真浏览器）**：壹座有队伍（含回合/决策）→ 谦面按 (owner,pack) 对应队显示同样的待拍板数/最近回合时间（数字对得上）；`RUN_DOMAIN_BASE_URL` 拔掉 / 壹座不可达 → 谦面如实「运行态暂不可得」，非空非 0 非「运行中」；无 pack 的谦面手动队 → 「未接入运行域」。
