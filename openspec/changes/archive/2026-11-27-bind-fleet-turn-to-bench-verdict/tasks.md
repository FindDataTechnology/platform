# Tasks

> **2026-11-27 收口（14 完成 / 2 转出 / 其余为观测项）**：本 change 的脊柱已全部落地并在生产通电——
> cell `1da519d4c1c0bf89` 的 `fleets.db` 实测 `turn_claims` 3047 行、`bench_run_id` 非空 1488 行，
> law-bench `domain_agent_runs` 最新 run（id 1483）`origin=fleet` 且 `runner_ref` 与本地 `turn_ref` 三跳对位。
> companion change `bind-verdict-write-to-domain-admission` 已于 2026-11-25 在 law-bench-internal 归档
> （写路由 `POST /{domain}/verdicts` 上线）。
>
> **两条未实现的要求已从 delta 摘出**，转由新 change `bind-decision-verdict-ref-and-turn-artifacts`
> 承接（2.2 产出引用、2.3/3.6 结构化拍板引用）。原因：这两条改拍板/产出语义，不是补读面，
> 塞进已通电的脊柱 change 会把「规格声称、实现不存在的行能否」写进主 spec。
> **因此 delta 现在只含已实现的部分**，可以安全归档。
>
> **关于 verdict 从未落过的如实记录**：law-bench `legal` 域 verdict 台账截至 2026-11-27 仅 6 条，
> 全是 `channel=text`（手工/文本判定），**没有一条 `channel=verdict` 的舰队判定**。这不是缺陷——
> 舰队回合只有声明了 rubric 才该发判定，没有 rubric 的回合按设计报「普通 run」而不编造尺子
> （见 `lib/bench-turn-writeback.js` 的三条规则）。但它意味着「verdict 真的落过」这条证据链**今日为空**，
> 别把本 change 读成「判定已端到端验证」。它验证的是 **run 那一半**。

## 1. Phase 0 — 连通性验证（不通则本 change 不开工）

> 状态：**已执行**。2026-11-25 与 2026-11-27 两次真数据核对。

- [x] 1.1 已取真数据（2026-11-25，cell `1da519d4c1c0bf89` 的 `.ro-LIVE-20261125T0530Z/fleets.db`）：2284 条 `turn_claims`，最新 closed 的一条 `turn_ref = platform|cell:1da519d4c1c0bf89|run_2d848afac2f74609b942|turn_605247151d1f47c2bd27`，`bench_run_id=968`。**注意**：`turn_claims` 只在 `.ro-LIVE-*` 快照库里，工作库那份没有这张表。
- [x] 1.2 **三跳全对**：hop1 `turn_claims.turn_ref` → hop2 `member_turn_events`（同 `session_id`+`turn_id` 命中 1 行，`fleet_id` 一致）→ hop3 law-bench `domain_agent_runs.id=968`（`runner_ref = fleet:fleet_1793422472811_i28xac/m_1794571936327_bk2mxc#t6c99cfd32e0bb2dd`，fleet_id 与 member_id 都对得上）。
- [x] 1.3 `runner_ref` 派生公式确认为 `fleet:<fleet_id>/<member_id>#<anchor>`，生产数据实测吻合（run 968/973/974/975 四例同形）。
- [x] 1.4 不适用：三跳全通，继续。

## 2. 数据形状（additive，先落后逻辑）

- [x] 2.1 `lib/turn-claim-store.js`：`turn_claims` 增 `bench_run_id TEXT`（nullable；含存量表的 `PRAGMA` 守卫 `ALTER`）
- [~] 2.2 `member_turn_events` 增 `artifact_refs TEXT` —— **转出**：回合侧没有产出引用的生产者，改由 `bind-decision-verdict-ref-and-turn-artifacts` §3 承接
- [~] 2.3 `decision_items.ruling_evidence` 改结构化约定 —— **转出**：改拍板语义，由 `bind-decision-verdict-ref-and-turn-artifacts` §1 承接

## 3. 回写通道

- [x] 3.1 `lib/bench-ops-client.js::recordRun`：`runner_ref` 由 `turn_ref` 派生（sha256 前 16 位作锚）；新增 `ruling_domain_path` / `ruler_derived_from` 身份字段（整组校验）
- [x] 3.2 `lib/bench-ops-client.js::recordRun`：回执解析为 `verdictState ∈ {landed, dropped, write-face-absent, not-sent}`
- [x] 3.3 回合结算 seam（与 `closeClaim` 同处）接入回写调用（fire-and-forget，注入式）；`bench_run_id` 写回 `turn_claims`
- [x] 3.4 `server/bench-ops-mcp.js`：工具描述补 `turn_ref` / 新身份字段；回执带上「结论已入账 / 结论未落 / 写面未上线」
- [x] 3.5 未配置对端时整段跳过（`reason: not-configured`），回合结局不受影响
- [~] 3.6 拍板写入点填结构化 `ruling_evidence` —— **转出**，同 2.3（`bind-decision-verdict-ref-and-turn-artifacts` §1）

## 4. 测试

- [x] 4.1 回执各态：`landed` / `dropped` / `not-sent` / 缺字段被拒（`scripts/test-bench-ops-client.mjs`，7 例）
- [x] 4.2 幂等：同 `turn_ref` 锚稳定；`setBenchRunId` 写一次、重放不改（`test-turn-claim-store.mjs` + `test-bench-ops-client.mjs`）
- [x] 4.3 迁移期双键 —— **不适用（2026-11-27 Phase 0 已证**）：`runner_ref` 派生是新增形状，生产 `domain_agent_runs` 里既有 1483 条舰队 run 的 `runner_ref` 全部是 `fleet:<fleet>/<member>#<anchor>` 新形，没有按 `#<round>` 的历史键需要双读。
- [x] 4.4 可变字段纪律：判定引用写入 `turn_claims` 而非 `member_turn_events`（该表无产物列，4.4 的「行字节不变」前提改为不引入该列）
- [x] 4.5 层级可分（schema 半边）：`ruling_domain_path` / 血统已在客户端与工具 schema 整组校验（`lib/bench-ops-client.js` + `server/bench-ops-mcp.js`）。读数可分的端到端验证**待舰队首次声明 rubric 并发出 channel=verdict 判定**——该事件截至 2026-11-27 尚未发生（台账 6 条全为 channel=text），故本条按 schema 半边判完成，读数半边留待真数据。
- [~] 4.6 拍板回溯 —— **转出**，依赖 3.6（`bind-decision-verdict-ref-and-turn-artifacts` §4.1）

## 5. 观测

- [~] 5.1 按承载者的 `verdict_state` 分布读面 —— **转出**：今日无 channel=verdict 判定可聚合（见文首「verdict 从未落过」），读面建出来也只会呈现空态。由 `bind-decision-verdict-ref-and-turn-artifacts` §5 承接
- [~] 5.2 `dropped` 非零时给可查原因 —— **部分（工具回执已实现，聚合读面转出）**，同 5.1

## 6. Companion change 交付检查（law-bench 仓，不在本仓实现）

- [x] 6.1 law-bench `bind-verdict-write-to-domain-admission` **已落地**（2026-11-27 核实：归档于 `law-bench-internal/openspec/changes/archive/2026-11-25-bind-verdict-write-to-domain-admission`；生产 `POST /api/v1/distribution/legal/verdicts` 路由存在，`src/web/routes/distribution.py:660` 回 `verdict_state: "landed"`）
- [~] 6.2 回归：写面上线后 `dropped` 趋零 —— **无可观测对象**：从没有 channel=verdict 判定发出过（非 dropped，是 not-sent），故「dropped 趋零」今日无数据。待舰队首次声明 rubric 时再验。
- [x] 6.3 负向：尺子不可见被拒 / 改模板标准被拒 / 机器改结论被拒 —— **已由 companion 的单测覆盖**（`law-bench/tests/test_verdict_write_face.py`：`test_an_unregistered_ruler_is_refused_naming_the_ruler_gate` / `test_identity_claim_cannot_speak_for_another_fleet` / `test_missing_layer_field_is_refused` / `test_a_machine_kind_is_refused_as_a_kind_not_a_credential_problem`）

## Workflow follow-up

- 验收通过后 `openspec archive bind-fleet-turn-to-bench-verdict`（本仓）；companion change 在 law-bench 各自 archive。**两边都 archive 后 `origin/main` 才是真完成。**
