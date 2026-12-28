# career-apply-executor-evidence Specification

## Purpose

career 蓝图里 us-a-apply-executor 是 draft 故事：它没有挂任何载体 change，2 条 Given/When/Then 场景也没有被任何 acceptance.yaml 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。早期归档 2026-12-11-recruitment-local-executor 没有 stories frontmatter 与 acceptance 声明，且按规约不改历史归档。

## ADDED Requirements

### Requirement: career 的 draft 故事 us-a-apply-executor 以兄弟仓生产入口的本地执行器代跑投递为证据源

career 蓝图 `us-a-apply-executor` SHALL 以 `fd-recruitment-mcp`（`3686a6b8d6e669806bd3f86e213078865bb3a563`）与 `fd-recruitment-bridge`（`3549a9c824bd7cb2efb007c56164df5751cfbe98`）的真实入口调用为证据对象；判据 MUST 可执行（pytest 场景用例 + Python 真跑探针，临时 SQLite、本地 fixture、不发外网、不写兄弟仓）并核对带日期回执；未确认意图、令牌过期/复用/篡改、unknown 自动重试 MUST 具名报红。

#### Scenario: 已确认意图设备绑定领取、一次性令牌校验、无入站端口、不上传凭据/简历、七键结果信封

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-apply-executor --scenario acc-a-apply-1`
- **THEN** 退出 0：配对设备 `verify_device_token` 认对设备、拒错设备、明文 token 不落库；`intents.create` 落 `awaiting_confirmation` 且 preview 只回 `answers_fields`；`intents.confirm(acknowledge_risk=True)` 落 `queued` 并发放 300s 一次性确认令牌；`intents.claim_next` 仅绑定设备可领取（其他设备 `empty`），payload 只含哈希与安全 id；云端与执行器两端 `confirmation.verify_token` 校验 token 的 intent/device/payload_hash 绑定并拒绝复用 `confirmation_reused`、改 payload `confirmation_invalid`；执行器 `validate_intent` 拒 `device_mismatch`、缺令牌/`payload_hash` 变化 `confirmation_invalid`、Cookie/密码/简历字段 `forbidden_intake_field`；`runtime.run(once)` 走 claim→status→apply→result 且 `socket.bind/listen` 0 次、静态扫描 bridge 包 0 处监听构造；结果恒为七键信封（`outcome=submitted` 且 `lease_id` 对齐领取）；云端 `finish` + 事件落 `succeeded/submitted`（`verification_required=0`）；云端可见面、SQLite 全表、本地日志均不含 Cookie/密码/简历正文/答案原值/明文 token

#### Scenario: 未确认意图/缺少或过期令牌被拒并回报缺项，unknown 要求人工核对不自动重试

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-apply-executor --scenario acc-a-apply-2`
- **THEN** 退出 0：未确认意图 `claim_next` 返回 `empty`、直接 claim `invalid_transition`；未勾选风险确认 `risk_not_acknowledged`；`payload_hash` 不符 `confirmation_invalid` 且保持 `awaiting_confirmation`；缺确认令牌执行返回七键失败信封 `error_code=confirmation_invalid`、0 次本地命令；过期令牌在 mcp 与 bridge 两端 `verify_token` 返回 `confirmation_expired`（篡改/设备不符 `confirmation_invalid`、复用 `confirmation_reused`）；unknown 演练执行器单次 `apply`、单次回传七键 `unknown/ACTION_UNCONFIRMED`，云端终态 `unknown` + 事件 `verification_required=1`，再领取 `empty`、租约过期不重排、重复回传 `invalid_transition`、同岗位重建 `duplicate_intent`、未知 outcome 兜底 `unknown`；页面 `recruitmentGate.ts` 的 unknown 文案要求人工到 BOSS/领英核对且 `autoRetry: false`

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-apply-executor-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/career.yaml` 的 `us-a-apply-executor` 的 `links.changes` 含 `career-apply-executor-evidence`，且 status 仍为 draft

### Requirement: us-a-apply-executor 的五条诚实边界由判据锁定且漂移即报红

career 蓝图 `us-a-apply-executor` 的五条诚实边界（执行器 `execute_intent` 未接线 `verify_token` 的 D5 遗留 / 缺项回报为七键信封而非独立 `missing[]` / `intents.create` 与 claim 的 `payload_hash` 序列化口径不同 / 兄弟仓工作树与关键文件指纹 / 故事保持 `draft`）SHALL 由 `scripts/test-career-stories.mjs` 判据与带日期回执锁定；上游漂移或声称已闭合 MUST 具名报红，未做的跨仓实现 MUST 如实登记而不伪造。

#### Scenario: 五条诚实边界可复核（verify_token 未接线 / 缺项七键信封 / payload_hash 两口径 / 兄弟仓指纹 / 故事 draft）

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-apply-executor --scenario acc-a-apply-1`（`acc-a-apply-2` 同样执行本组判据）
- **THEN** 退出 0：①执行器 `execute_intent` 未接线 `verify_token`（D5 遗留）——回执 `acc_a_apply_2.expired_token.executor_runtime_calls_verify_token === false` 且与兄弟仓 `fd_recruitment_bridge/runtime.py` 源码实读一致（出现 `verify_token` 即报红提示重采集回执），两端 `confirmation.py` 均有 `def verify_token(`；②「拒绝并回报缺失项」= 七键结果信封 `error_code=confirmation_invalid` + `missing_field=confirmation_token`（`key_count=7`、`runner_calls=0`），无独立 `missing[]` / `missing_fields` 字段；③回执 `acc_a_apply_1.payload_hash_serialization` 五项均 `true`（`intents.create` 带空格 JSON、`claim`/确认令牌紧凑 JSON 且两值不同、确认用 create 值、令牌绑定 claim 值）；④兄弟仓当前 HEAD / 13 个关键文件 sha256 / 工作树干净状态与带日期回执一致，`fd-recruitment-mcp` 未跟踪条目仅 harness 生成 `.facet*`；⑤`product-blueprints/career.yaml` 的 `us-a-apply-executor.status === "draft"`、`links.changes` 含 `career-apply-executor-evidence`、两条验收正文与冻结文本逐字一致；回执 `honest_boundaries` 至少 4 条；改写任一字段 / 声称闭合 / 改验收正文 / 标 verified 的 8 条负例自证均被拒