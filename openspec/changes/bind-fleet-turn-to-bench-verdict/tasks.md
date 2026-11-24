# Tasks

> **2026-11-25 复核留任**：9/24。delta 8/9 未合主 spec。与 law-bench-internal 的 bind-verdict-write-to-domain-admission 是一对（两边各自 archive 才算完成）。真欠账。


## 1. Phase 0 — 连通性验证（不通则本 change 不开工）

> 状态：**未执行**。需要现网数据（cell 的 `fleets.db` + law-bench 生产 PG），本机不可达。
> 第 2–4 节的实现已落地并通过单测；一旦 Phase 0 证明三跳对不上，第 3.3 的调用点需回退。

- [ ] 1.1 取一条真实历史回合：从某 cell 的 `fleets.db` 挑一条已 `closed_at` 的 `turn_claims` 行
- [ ] 1.2 证明三跳能对上：`turn_claims.turn_ref` → `member_turn_events`（同 `session_id`/`turn_id`）→ 对端 `domain_agent_runs`（同 `fleet:<ref>/<post>` 前缀）
- [ ] 1.3 把实测结论写回 design.md「Context」，并据此确认 `runner_ref` 派生公式（若对端无任何历史行，先落一条真数据再验）
- [ ] 1.4 若三跳有一跳对不上：停止，记录缺口，不进入第 2 节

## 2. 数据形状（additive，先落后逻辑）

- [x] 2.1 `lib/turn-claim-store.js`：`turn_claims` 增 `bench_run_id TEXT`（nullable；含存量表的 `PRAGMA` 守卫 `ALTER`）
- [ ] 2.2 `server/routes/fleets-db.js`：`member_turn_events` 增 `artifact_refs TEXT`（nullable）—— **未做**：turn event 行今天没有产物字段，`counts/artifactRefs` 是 run 台账侧概念，暂不引入
- [ ] 2.3 `decision_items.ruling_evidence` 改结构化约定 —— **未做**：写入点唯一且是自由文本（`fleets.js:2800`），属改拍板语义，留给后续

## 3. 回写通道

- [x] 3.1 `lib/bench-ops-client.js::recordRun`：`runner_ref` 由 `turn_ref` 派生（sha256 前 16 位作锚）；新增 `ruling_domain_path` / `ruler_derived_from` 身份字段（整组校验）
- [x] 3.2 `lib/bench-ops-client.js::recordRun`：回执解析为 `verdictState ∈ {landed, dropped, write-face-absent, not-sent}`
- [x] 3.3 回合结算 seam（与 `closeClaim` 同处）接入回写调用（fire-and-forget，注入式）；`bench_run_id` 写回 `turn_claims`
- [x] 3.4 `server/bench-ops-mcp.js`：工具描述补 `turn_ref` / 新身份字段；回执带上「结论已入账 / 结论未落 / 写面未上线」
- [x] 3.5 未配置对端时整段跳过（`reason: not-configured`），回合结局不受影响
- [ ] 3.6 拍板写入点填结构化 `ruling_evidence` —— **未做**，同 2.3

## 4. 测试

- [x] 4.1 回执各态：`landed` / `dropped` / `not-sent` / 缺字段被拒（`scripts/test-bench-ops-client.mjs`，7 例）
- [x] 4.2 幂等：同 `turn_ref` 锚稳定；`setBenchRunId` 写一次、重放不改（`test-turn-claim-store.mjs` + `test-bench-ops-client.mjs`）
- [ ] 4.3 迁移期双键（新键未命中而旧键命中 → 读回旧行）—— **未做**：派生公式是新增，线上旧行没有旧键需要双读；若 Phase 0 发现线上有按 round 的历史键，再补
- [x] 4.4 可变字段纪律：判定引用写入 `turn_claims` 而非 `member_turn_events`（该表无产物列，4.4 的「行字节不变」前提改为不引入该列）
- [ ] 4.5 层级可分：`ruling_domain_path` / 血统已在客户端与工具 schema 校验；读数可分需对端 verdict 行落地后验（依赖 companion）
- [ ] 4.6 拍板回溯 —— 依赖 3.6

## 5. 观测

- [ ] 5.1 按承载者的 `verdict_state` 分布读面 —— **未做**
- [ ] 5.2 `dropped` 非零时给可查原因 —— **部分**：工具回执已给中文原因，聚合读面未做

## 6. Companion change 交付检查（law-bench 仓，不在本仓实现）

- [ ] 6.1 确认 law-bench `bind-verdict-write-to-domain-admission` 已落地
- [ ] 6.2 回归：写面上线后 `dropped` 趋零
- [ ] 6.3 负向：尺子不可见被拒 / 改模板标准被拒 / 机器改结论被拒

## Workflow follow-up

- 验收通过后 `openspec archive bind-fleet-turn-to-bench-verdict`（本仓）；companion change 在 law-bench 各自 archive。**两边都 archive 后 `origin/main` 才是真完成。**
