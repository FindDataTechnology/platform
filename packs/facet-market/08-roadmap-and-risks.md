# 08 · 路线图与风险台账

> 槽位：⑧ 路线图与风险台账 ｜ rev: 2 ｜ 更新：2026-12-28 ｜ 状态：draft
> 一级依据：`sources/research/facet.md`（2026-12-28 领域调研档案）｜ 核心蓝图：`facet-core` v39、`facet-capability-assembly` v10、`long-term-collaboration` v23、`goal-driven-self-iteration` v2、`harness-context-control` v3、`agent-rbac` v40、`agent-communication` v2、`facet-steward-team` v3、`team-builder` v4、`work-narrative` v1｜ 运行证据：`docs/facet-work-nodes.md`（2026-12-25 核实）、`docs/fix-log.md`｜ 市场快照：`sources/domains.json#facet`、`facet-market.yaml` v4（仅供给入口面）

## 路线图（以可验收的里程碑组织，不做日期承诺）

### M0 · 领域调研与 v2 纠偏（已达成 · draft v2）
- **已完成**：
  - 写出 `sources/research/facet.md`：跨 12+ 份核心蓝图、`docs/facet-work-nodes.md`、`docs/multi-agent-collaboration-explore.md`、`docs/fix-log.md` 调研，明确 FACET = Multi-Harness × Multi-Agent 编排与长期协作平台，市场只是供给入口面。
  - 重写 8 槽位 + 能力图 + 验收标尺，删除 v1「只写市场」的定位与交付链路。
  - 保留原金样本（`domain-entry.json` + `facet-market.yaml` v4 + `related/facet-core.yaml` v39）及 `verify-golden.py` 一致性校验；新增 `06-golden-samples/research-evidence.md` 跨蓝图证据索引。
- **事实基线**：核心蓝图 12+；outcomes 7；核心机制 6 类（多 harness ACP / 能力装配 / Facet work+Goal Loop / RBAC / agent 交流 / Work Narrative）；市场面 167 个公开 pack（2026-12-26 快照）。

### M1 · 多 harness ACP 实测与回执（下一步最近）
- **目标**：在真实环境用 **≥2 家已安装 harness**（按 `harness-context-control` v3 口径，不写死某一家）完成真实 ACP 握手、会话内切模型/思考力度、上下文用量/注入控制，并留时间/命令/输出摘要进 `06-golden-samples/test-evidence.md`。
- **验收**：握手返回的 agentInfo/configOptions/modes 可查；至少一次同会话切换模型/思考力度不丢上下文；失败场景（harness 未装/握手失败/不支持切换）明确报错而非静默新开会话。
- **前置**：本机已安装可用 harness；当前本包未实测，只按蓝图/记忆口径记录。

### M2 · 能力装配全链路归因（核心编排闭环）
- **目标**：用一条真实工作卡跑通「能力原子声明 → 按目标/岗位/权限/预算装配 capability-set/1 快照 → 工作卡携带快照 → Facet work 执行 → 独立验证/CI → evidence/ledger 归因到能力集」。
- **验收**：装配输出确定可复现并解释选中/延后/排除；执行记录能回答「哪套能力→什么结果」；至少有一条验证结果回流到能力清单/团队/验证体系的路径记录（可先手工闭环，标清自动化缺口）。
- **前置**：`capability-set/1` schema/实现（`packages/facet-kernel/src/capability-assembly.js`）与 Facet work 节点可用。

### M3 · Goal Loop + Work Narrative + RBAC 长期协作闭环
- **目标**：一个跨月目标在 Goal Loop 下自动扫描缺口→派生 Facet work 任务→跨 harness 执行→独立验证/CI→红回流→暂停决策包；同时工作叙事与 context pack 从权威账本自动投影；RBAC 覆盖工具/目录/业务动作并留痕。
- **验收**：叙事与 context pack 同源、可追溯引用（`[ev:<eventId>]`）；任何新 harness 接手可拿目标/阶段/决策/标准生效版本/证据/记忆；RBAC 撤销即时生效、deny 优先、未知 action fail-closed。
- **前置**：Goal Loop v2 自动扫描/派发实现；`work_narrative_*` 表与投影任务；`lib/rbac-decision.js` 接入面。

### M4 · 市场供给面与持续同步
- **目标**：保持市场作为供给入口面可用（免登浏览/双轴筛选/订阅安装/listing 规则），并把能力原子声明带回市场 listing；源目录/蓝图变化后按 `extract_domain_sources.py` + `check-workspace.mjs` 同步。
- **验收**：市场面内容不反客为主；能力原子声明可被装配器消费；所有槽位与调研档案版本一致。

## 风险台账

| ID | 风险 | 级别 | 证据 / 现状 | 缓解与下一步 | 责任 / 复查 |
|---|---|---|---|---|---|
| R-01 | 领域定位偏差（再退回「只有市场」或单家 harness 壳） | 高 | v1 曾把 `facet` 映射为 `facet-market` 蓝图，只写市场浏览/筛选/订阅，漏掉核心编排；v2 已按调研档案纠正 | 一级真源固定为 `sources/research/facet.md`；07 G6/H1 阻断定位退回；写新内容先读调研档案；每次改版核对 D-02 | main-agent；每次改版 |
| R-02 | 范围过大导致包失焦（FACET 机制面很广） | 中 | 涉及 12+ 蓝图：core/capability-assembly/long-term-collaboration/goal-loop/ACP/RBAC/communication/steward/team-builder/work-narrative/market 等 | 以 01 §Outcomes O1–O7 与 05 D-01–D-08 为边界；核心机制必写，未来态标「蓝图目标/未端到端」；不把每个子蓝图扩成独立章节 | main-agent；每次改版 |
| R-03 | 多 harness 现实差距（ACP 支持因 harness 而异） | 高 | `harness-context-control` v3 记录「能连」仍停在最小握手的历史问题；本包未实测任何 harness | M1 用 ≥2 家真实 harness 复跑并落 test-evidence；不支持的能力明确报错；不静态猜模型列表；不写死某一家 | main-agent；M1 前 |
| R-04 | 边界冲突（与 Tide/智语/市场/权限职责混淆） | 高 | `long-term-collaboration` v23 / `agent-rbac` v40 / `agent-communication` v2 / `facet-market` v4 各自有 out_of_scope；用户 2026-12-24 明确交流单一内核、智语是产品层、Tide 是 FACET 的解决方案不是全部 | 05 D-03 单一内核红线；叙事只读投影；不新建第二套 IM/权限/记忆/调度；评审 H2 逐条检查 | 评审人；每次发布前 |
| R-05 | 蓝图版本漂移（12+ 份蓝图持续演进） | 高 | 本包引用版本：facet-core v39 / capability-assembly v10 / long-term-collaboration v23 / goal-loop v2 / harness-context-control v3 / rbac v40 / communication v2 / steward v3 / team-builder v4 / work-narrative v1 / facet-market v4 | `extract_domain_sources.py --check` 校验目录快照；调研档案 §8 记录蓝图版本；源蓝图更新后重读并升槽位 rev；过期内容标 degraded | main-agent；每月/改源后 |
| R-06 | 线上/实测状态未取得，误写成已验证 | 中 | 本包只含蓝图/文档/快照证据，未线上实跑；目录 solves stale 0 不等于本机实测 | 07 G6/H5 与 evidence_policy；未实测只写「蓝图/文档口径」；需要时按 M1/M2/M3 落 test-evidence | main-agent；每次引用前 |
| R-07 | `domains.json#facet` 旧条目与领域调研档案冲突 | 高 | 源快照条目只描述市场（tagline「智能体市场：公开 pack 匿名可浏览，按分类筛选，订阅安装进工作区」），并把「装功能集之前先看透」当愿景；与 FACET 核心定位不一致 | 以 `sources/research/facet.md` 为一级口径；08 登记冲突；后续在源仓库更新 `domains.json` 走其评审/CI；重跑 extract 前不覆盖本包内容 | main-agent / 源仓库 owner；下次同步前 |

## 待拍板问题

1. **正式定义与权威顶层文档**：FACET 的正式定义是否就是「AI-native、Multi-Harness × Multi-Agent 编排与长期协作平台」？源仓库是否已有更新的顶层蓝图/定义要作为唯一权威？
2. **用户原话确认**：「Marty Harness、Marty agent 的编排」是否即「Multi-Harness、Multi-Agent 的编排」？当前按此理解。
3. **pack id / 命名**：是否把历史 `facet-market` 改为更中性的 `facet-orchestration` / `facet-platform`（会影响线上 URL、catalog 与目录）；当前保留 id、改显示名与内容。
4. **下一里程碑优先级**：M1 多 harness 实测 vs M2 能力装配全链路归因，哪个先作为验收样本？
5. **市场面处理**：保留 `facet-market` 作为独立子 pack（市场供给面）还是仅作为本 pack 的 O7 与 05 术语？当前在同一 pack 内保留为供给面。

## 明确不做 / 本期边界
- 不把 FACET 写成只有智能体市场；不把某一家 harness 写死为默认前提；不替代权威执行/调度/权限/IM/记忆系统；不编造线上实测、harness 握手、节点在线数或模型列表。
- 不把 PNG/HTML 当唯一真源：无视觉能力的模型、Git diff 与跨版本变更都必须读文本真源 + `sources/research/facet.md`。

## 下一轮直接复跑命令（按顺序）
```bash
python3 tools/extract_domain_sources.py --check
python3 packs/facet-market/06-golden-samples/verify-golden.py
node render-views.mjs packs/facet-market
node build-review.mjs packs/facet-market
node check-pack.mjs packs/facet-market
node check-workspace.mjs
python3 tools/shot_review.py packs/facet-market/00-pack-review.html
```