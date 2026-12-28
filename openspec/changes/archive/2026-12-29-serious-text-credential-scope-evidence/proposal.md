---
lane: fix
stories:
  - us-st-credential-scope
---

# Change: serious-text-credential-scope-evidence

## Why

`us-st-credential-scope`（检索凭据按面分权——吊销即时生效）的实现已经在 2026-12-29 落地于本仓（sprint-20261229-000715 pkt-082，commit `1d6bd79047`）：

- `lib/legal-text-credential-scope.js`：按面（`web` / `agent` / `preset`，含中文与 `gateway_mcp` 等别名）签发各自独立的检索凭据（每张独立 id + token，token 只在签发时返回一次，投影/列表/事件只留 sha256 前 12 位指纹）；`revokeCredential` 只吊销目标凭据、不影响其他面与同面其他凭据；`authenticateCredential` 每次调用即时查状态（无缓存、无宽限窗口），已吊销 → 401 `CREDENTIAL_REVOKED`、面不符 → 401 `CREDENTIAL_FACE_MISMATCH`、未知 → 401 `CREDENTIAL_UNKNOWN`、缺凭据 → 401 `CREDENTIAL_MISSING`；所有被拒调用写入拒绝事件并由 `listRejectionEvents` 按凭据 / 面 / 人 / 原因 / 指纹 / 时间窗可查（谁在何时用了哪张凭据，含吊销时刻与吊销人）；
- `server/routes/legal-text.js`：暴露 `POST /api/legal-text/credentials`（签发）、`GET /api/legal-text/credentials`（列表投影）、`POST /api/legal-text/credentials/revoke`（吊销）、`POST /api/legal-text/credentials/authenticate`（面调用闸）、`GET /api/legal-text/credentials/rejections`（拒绝事件查询）；检索 `/search` 与检索式重放带凭据时先过 `credentialGate`，已吊销凭据 → 401 拒绝，未带凭据保持原行为；
- 测试与探针：`lib/legal-text-credential-scope.test.js`（10 条单测）、`server/routes/legal-text.test.js`（含 4 条凭据测试，覆盖真实 loopback HTTP 全流程：吊销 agent 凭据后检索 401、网页/预设面仍 200、拒绝事件可查）、`scripts/test-serious-text-stories.mjs` 的 `us-st-credential-scope.acc-st-cs-1|2` 两条场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的凭据分权行为，也不把故事状态手改为 verified。

## Stories

- `us-st-credential-scope` — 检索凭据按面分权——吊销即时生效（r-ops / r-agent）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-st-cs-1` / `acc-st-cs-2` 到可复跑探针 `scripts/test-serious-text-stories.mjs --story us-st-credential-scope --scenario acc-st-cs-1|2`。
2. 新增 `specs/serious-text-credential-scope-evidence/spec.md` 规格增量，锁住三面独立凭据与吊销 agent 面后即时 401 且网页/预设面不受影响、复用已吊销凭据被拒且拒绝事件可查（谁在何时用了吊销凭据）、以及探针可执行证据口径。
3. `product-blueprints/serious-text.yaml`：为 `us-st-credential-scope` 登记 `links.changes: [serious-text-credential-scope-evidence]`，蓝图 version 11→12 并追加 history v12（故事正文与 `status: draft` 保持不变）。

## 判据口径

- `acc-st-cs-1`：用 `createCredentialStore` + `issueCredential` 为 `web` / `agent` / `preset` 三个面分别签发独立凭据（3 个 token、3 个 id 互不相同且各自绑定对应面）；吊销前 agent 面凭据可 200 调用；吊销 agent 面凭据（同一时间戳 `t`）后，agent 面调用立刻 401 `CREDENTIAL_REVOKED` 且拒绝信息明确含「吊销」；网页与预设面凭据在同一时刻仍 200 可用；web 面凭据跨面用于 agent 面被 401 拒绝（按面分权）。
- `acc-st-cs-2`：为 agent 面签发凭据并吊销后，以另一 actor 在吊销后的时刻复用该已吊销凭据：返回 401 `CREDENTIAL_REVOKED` 且拒绝信息明确含「吊销」；`listRejectionEvents` 按 `credential_id` 可查到恰好 1 条拒绝事件，记录 `reason=revoked`、`actor`（谁）、`at`（何时）、`credential_id`、`face=agent`、`revoked_at`；按 `actor + since..until` 时间窗可查；凭据列表与拒绝事件均不泄露 token 明文。
- 另有 `node --test lib/legal-text-credential-scope.test.js` 10 条全绿、`server/routes/legal-text.test.js` 凭据相关 4 条全绿（含真实 loopback HTTP 全流程：吊销 agent 凭据后 `/api/legal-text/search` 401、网页/预设面仍 200、拒绝事件可查）。

## Non-goals

- 不改 `lib/legal-text-credential-scope.js` / `server/routes/legal-text.js` 的运行时行为，不重实现凭据分权与吊销；
- 不改 `product-blueprints/serious-text.yaml` 的故事正文与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改其他故事的载体状态；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-text-credential-scope-evidence/*`、`product-blueprints/serious-text.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-serious-text-stories.mjs`（`us-st-credential-scope.acc-st-cs-1|2`）与既有单测。