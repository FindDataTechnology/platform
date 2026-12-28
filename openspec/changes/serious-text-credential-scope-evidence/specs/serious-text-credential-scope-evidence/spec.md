# serious-text-credential-scope-evidence Specification

## Purpose

锁定 serious-text 蓝图 `us-st-credential-scope`（检索凭据按面分权——吊销即时生效）的证据口径：本仓 `lib/legal-text-credential-scope.js` 为三个面（`web` / `agent` / `preset`）签发各自独立的检索凭据，`revokeCredential` 只吊销目标凭据且即时生效，`authenticateCredential` 每次调用无缓存查状态（已吊销 → 401 `CREDENTIAL_REVOKED`），被拒调用写入可由 `listRejectionEvents` 查询的拒绝事件（谁在何时用了哪张吊销凭据）；`server/routes/legal-text.js` 暴露 `/api/legal-text/credentials*` 端点并在检索入口带凭据时过面闸；`scripts/test-serious-text-stories.mjs` 的 `us-st-credential-scope.acc-st-cs-1|2` 直接调用上述真实实现取证，并由 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 三个面各自独立凭据，吊销 agent 面凭据后 agent 调用立即 401 且网页与预设面不受影响
系统 SHALL 为 `web` / `agent` / `preset` 三个面分别签发独立凭据（每张凭据独立 id 与 token，token 只在签发时返回一次，列表/投影不泄露明文）；吊销某一张凭据 MUST 只作用于目标凭据，其他面及同面其他凭据不受影响；鉴权 MUST 每次调用即时查状态（无缓存、无宽限窗口），已吊销凭据的下一次调用 MUST 返回 401 `CREDENTIAL_REVOKED` 并在信息中明确说明已吊销；跨面使用凭据 MUST 被拒（401 `CREDENTIAL_FACE_MISMATCH`）。

#### Scenario: 吊销 agent 面凭据后 agent 调用立刻 401，web/preset 仍 200
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-credential-scope --scenario acc-st-cs-1`
- **THEN** 输出 `pass us-st-credential-scope.acc-st-cs-1: …` 并退出 0；三面凭据的 token 与 id 互不相同且各自绑定对应面；吊销前 agent 面凭据返回 200；吊销 agent 面凭据后同一时间戳起 agent 面调用立刻 401 `CREDENTIAL_REVOKED`，网页与预设面仍 200；web 面凭据用于 agent 面被 401 拒绝

### Requirement: 复用已吊销凭据被明确拒绝，且拒绝事件可查（谁在何时用了吊销凭据）
已吊销凭据被复用时，系统 SHALL 明确拒绝并返回 401 `CREDENTIAL_REVOKED`（信息含「吊销」），且 MUST 写入拒绝事件；拒绝事件 MUST 记录 `reason=revoked`、`actor`（谁）、`at`（何时）、`credential_id`、`face` 与 `revoked_at`，并可由 `listRejectionEvents` 按凭据 / 人 / 时间窗查询；拒绝事件与凭据列表 MUST NOT 泄露 token 明文。

#### Scenario: 复用已吊销凭据被 401 拒绝且拒绝事件记录谁在何时使用
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-credential-scope --scenario acc-st-cs-2`
- **THEN** 输出 `pass us-st-credential-scope.acc-st-cs-2: …` 并退出 0；复用已吊销凭据返回 401 `CREDENTIAL_REVOKED`；按 `credential_id` 查拒绝事件恰好 1 条且记录 `reason=revoked`、`actor=agent-runner@host-a`、`at=2026-12-28T11:06:00.000Z`、`face=agent` 与吊销时刻；按 `actor + since..until` 时间窗可命中 1 条；凭据列表与拒绝事件均不含 token 明文

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-serious-text-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/legal-text-credential-scope.js`）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-st-cs-1` / `acc-st-cs-2`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-text-credential-scope-evidence` 与两条探针命令
- **THEN** 声明校验输出 `serious-text-credential-scope-evidence: 2 scenario declaration(s) valid`，两条探针均输出 `pass us-st-credential-scope.acc-st-cs-1` / `pass us-st-credential-scope.acc-st-cs-2` 并退出 0