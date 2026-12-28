---
stories:
  - us-a-apply-executor
---

# career 故事证据：本地执行器代跑投递（云端只存意图，兼容层写路径）

## Stories

- us-a-apply-executor

## Why

career 蓝图里 `us-a-apply-executor` 是 draft 故事：它没有挂任何载体 change，2 条 Given/When/Then 场景也没有被任何 `acceptance.yaml` 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。早期归档 `2026-12-11-recruitment-local-executor` 没有 `stories` frontmatter 与 acceptance 声明，且按规约不改历史归档。

实现本体在两个兄弟仓（本仓只补故事场景声明、真跑判据、带日期回执与蓝图侧 `links.changes` 登记）：

- 云端 `fd-recruitment-mcp`（`3686a6b8d6e669806bd3f86e213078865bb3a563`，2026-12-12）：
  - `store.create_pairing_code` / `store.pair_device` / `server.verify_device_token`：配对设备、设备 token 只存 `sha256(token+pepper)`；
  - `intents.create` → `intents.confirm`（UI-only，必须 `acknowledge_risk=True` 且 `payload_hash` 一致）→ `intents.claim_next`（按设备领取，一次一条，租约 60s）→ `intents.start` / `finish` → `server._append_result_event`；
  - `confirmation.issue_token` / `verify_token`：5 分钟一次性确认令牌（HMAC 签名、绑定 intent_id/device_id/payload_hash、jti 一次性、过期拒绝），`confirmation.py` 在云端与执行器两端同格式；
  - `intents.create` 只存 `resume_ref` 别名与 `answers_hash`/`answers_fields`，`claim` payload 只带哈希与安全 id，不落简历正文/答案原值。
- 执行器 `fd-recruitment-bridge`（`3549a9c824bd7cb2efb007c56164df5751cfbe98`，2026-12-08）：
  - `runtime.validate_intent`：校验 `device_id`、`confirmation_token` 存在、`payload_hash` 一致、禁传 Cookie/密码/简历等字段（`forbidden_intake_field`）；
  - `runtime.execute_intent` / `runtime.run`：出站 claim / heartbeat / result（`cloud.py` 只有出站 HTTP），无任何入站监听端口；状态/投递经 `boss-agent-cli` JSON 七键信封解析；
  - `runtime._result`：结果恒为七键信封（`outcome/error_code/evidence_hash/source_tool/source_tool_version/executed_at/lease_id`）；unknown 回传一次后云端终态 `unknown`，不自动重试。
- 页面口径 `web/src/lib/recruitmentGate.ts`：`unknown` 文案要求人工到 BOSS/领英核对、`autoRetry: false`。

本仓缺的是 change 侧场景声明、真跑判据（跑兄弟仓真实入口 + 带日期回执）与蓝图侧 `links.changes` 双侧登记。本 change 只补故事证据载体与可复跑场景判据，不重复实现兄弟仓行为；基于当前 main（`origin/main@f586e7da53`，career 蓝图 v19）重新落地，不改既有蓝图故事正文与 `status: draft`。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-a-apply-executor.acc-a-apply-1` / `acc-a-apply-2`），target 指向 `node scripts/test-career-stories.mjs --story us-a-apply-executor --scenario <id>`。
2. `scripts/test-career-stories.mjs`：新增两条场景判据——定位兄弟仓 `fd-recruitment-mcp` 与 `fd-recruitment-bridge`（`FD_RECRUITMENT_MCP_ROOT` / `FD_RECRUITMENT_BRIDGE_ROOT` 可覆盖，默认 `~/finddata/...`），跑关键 pytest 用例 + `scripts/probe-recruitment-apply-executor.py` 真跑云端/执行器生产入口，并核对 `receipts/apply-executor-2026-12-29.json` 回执口径。
3. `scripts/probe-recruitment-apply-executor.py`：真跑探针（临时 SQLite `FD_RECRUITMENT_DB`、本地 fixture、注入 transport，不发外网请求、不写兄弟仓；`--capture-receipt` 可复现回执）。
4. `receipts/apply-executor-2026-12-29.json`：2026-12-29 从本机两个兄弟仓检出真跑采集（记录各自提交号与关键文件 sha256）。
5. `specs/career-apply-executor-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
6. 蓝图 `product-blueprints/career.yaml` 的 `us-a-apply-executor` 挂 `links.changes: [career-apply-executor-evidence]` 并在 history 追加本 change 登记条目；`status` 保持 draft（蓝图草稿状态不手改，更不手改 verified）。

## 判据口径

- `acc-a-apply-1`：真跑云端 + 执行器生产入口。配对设备 → `verify_device_token` 认对设备/拒错设备且明文 token 不落库 → `intents.create`（`awaiting_confirmation`，preview 只回 `answers_fields`）→ `intents.confirm(acknowledge_risk=True)`（`queued`，发放 5 分钟一次性确认令牌）→ `intents.claim_next`（设备绑定、其他设备 `empty`、payload 只有哈希/安全 id）→ 两端 `confirmation.verify_token` 校验令牌声明并拒绝复用 `confirmation_reused` / 改 payload `confirmation_invalid` → 执行器 `validate_intent` 拒绝 `device_mismatch`、缺令牌 `confirmation_invalid`、payload_hash 变化 `confirmation_invalid`、Cookie/密码/简历字段 `forbidden_intake_field` → `runtime.run(once)` 经注入 transport 走 claim→status→apply→result，期间 monkeypatch `socket.bind/listen` 断言 0 次调用（静态扫描 bridge 包 0 处监听构造）→ 结果七键信封 `outcome=submitted` 且 `lease_id` 对齐、Boss argv 序列固定 → 云端 `finish` + `_append_result_event` 落 `succeeded/submitted`（`verification_required=0`）→ 云端可见面、SQLite 全表、本地日志均不含 Cookie/密码/简历正文/答案原值/明文 token。
- `acc-a-apply-2`：未确认意图 `claim_next` 返回 `empty`、直接 claim `invalid_transition`；未勾选风险确认 `risk_not_acknowledged`；payload_hash 不符 `confirmation_invalid` 且状态保持 `awaiting_confirmation`；缺确认令牌直接执行返回七键失败信封 `error_code=confirmation_invalid`、0 次本地命令。过期令牌在 mcp 与 bridge 两端 `verify_token` 均返回 `confirmation_expired`（篡改 payload/设备不符 `confirmation_invalid`、复用 `confirmation_reused`）。unknown 演练：执行器单次 `apply`、单次回传七键 `unknown/ACTION_UNCONFIRMED`；云端 `unknown` 终态 + 事件 `verification_required=1`；再领取 `empty`、租约过期不重排、重复回传 `invalid_transition`、同岗位重建 `duplicate_intent`、`_result_state` 未知串兜底 `unknown`；页面 `recruitmentGate.ts` `unknown` 文案要求人工核对且 `autoRetry: false`。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 蓝图场景写「执行器领取并执行；Then 校验 device_id 与一次性令牌」：`fd-recruitment-bridge` 与 `fd-recruitment-mcp` 的 `confirmation.verify_token` 均实现签名/过期/jti 一次性校验（回执实测 `confirmation_expired` / `confirmation_reused` / `confirmation_invalid`）；但 bridge `runtime.validate_intent` 目前只校验 `device_id`、`confirmation_token` 存在与 `payload_hash` 一致，**尚未在 `execute_intent` 中接线 `verify_token`**（设计 D5 遗留）。本 change 不伪造执行器端验签已闭合，回执 `executor_runtime_calls_verify_token=false` 如实记录该边界。
- 蓝图场景写「拒绝并回报缺失项」：实现为七键结果信封的 `error_code=confirmation_invalid`（缺 `confirmation_token` / `payload_hash` 不符）、`device_mismatch`（`device_id` 不符）、`forbidden_intake_field`（禁传 Cookie/密码/简历字段），没有独立 `missing[]` 字段；回执以 `missing_field=confirmation_token` 登记缺项口径。
- `intents.create` 回包的 `payload_hash` 使用带空格的 JSON 序列化（`intents._hash`），`claim`/确认令牌使用紧凑 JSON 规范化哈希（`confirmation._payload_hash`）——同一 payload 两值不同；确认页用 create 值、执行器校验 claim 值与令牌声明一致，两端各自闭环。本 change 不修改该实现。
- `unknown` 要求人工核对且不自动重试：由云端 `unknown` 终态 + 事件 `verification_required=1` + 同岗位重建 `duplicate_intent` + 租约过期不重排 + 页面 `unknown` 文案与 `autoRetry: false` 共同保证。
- 本机 `fd-recruitment-mcp` 工作树有 harness 生成的未跟踪 `.facet*` 文件（非本 change 改动）；回执 `worktree_clean` 如实记录。
- 上述边界在 2026-12-29 pkt-001 由 `scripts/test-career-stories.mjs` 的 `executorBoundaryError`/`checkExecutorHonestBoundaries` 固化为判据（回执字段 + 兄弟仓源码/HEAD/sha256/工作树实读 + 蓝图解析，8 条负例自证）；探针重采集回执新增 `acc_a_apply_1.payload_hash_serialization` 与第 4 条 `honest_boundaries`。边界未闭合前不写成已闭环，上游若漂移（接线 `verify_token` / 统一 hash 口径 / 兄弟仓改动 / 故事被改状态或验收正文）判据即报红，要求重采集回执并更新登记。

## 非目标

- 不把蓝图故事状态改成 verified（由 Tide gate / story verdict 按证据判定）；不改 `product-blueprints/*.yaml` 的 status。
- 不修改兄弟仓 `fd-recruitment-mcp` / `fd-recruitment-bridge` 的代码或测试；回执固定到上述提交与文件指纹。
- 不新增宿主 HTTP 路由或 RBAC 清单条目，不在本仓重复实现兄弟仓逻辑。
- 不联网、不接触真实招聘账号/凭据/Cookie；探针只用临时 SQLite 库与本地 fixture，transport 注入本地函数。