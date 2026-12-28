# career-apply-executor-evidence Specification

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