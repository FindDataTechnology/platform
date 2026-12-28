---
lane: fix
stories:
  - us-rbac-wire-enforce
---

# Change: agent-rbac-wire-enforce

## Why

`us-rbac-wire-enforce` 的实现与真实复跑验收已经落地：`rbac/services/wire.json` 为 enforce（285 动作、8 个角色，`identity.require=true`、`guard.unmatched=deny`），`scripts/rbac-wire-acceptance.mjs` 真起真实 fd-wire-api（FastAPI + 现成 SQLite 库，8146）+ 独立 Facet 裁决点（3180）+ rbac-proxy（3215），自动落库 670 条核心角色策略并走 shadow → enforce；`test/rbac-wire-enforce.test.mjs` 锁定清单、670 条核心策略模板与验收脚本检查项。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 的实时缺口扫描因而持续把它列为 story gap，声明覆盖与执行证据链无法闭合。

本 change 只补故事证据载体与可复跑验收契约，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-wire-enforce` — wire 公开联系表单写接口切 enforce，验证 plans 读 allow、未授权联系表单 403 且不落库、operator 202 落库。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-wire-enforce` 故事上登记 `links.changes: [agent-rbac-wire-enforce]`（`status: ready` 保持不变），并追加蓝图 history v45。
- 新增 `acceptance.yaml`，用 `command-succeeds` 绑定 `node --test test/rbac-wire-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service wire`，声明覆盖 `us-rbac-wire-enforce.A1` 场景。
- 新增 `specs/rbac-wire/spec.md` 规格增量并同步 `openspec/specs/rbac-wire/spec.md`，锁住 285 动作 / 8 角色、viewer 123 / operator 262 / admin 285 共 670 条核心策略模板、真实上游验收脚本的 12 项检查与 `BLOCKED(needs-environment)` 边界。
- 记录本轮真实复跑结果：`node scripts/rbac-wire-acceptance.mjs` 输出 `WIRE_ENFORCE_ACCEPTANCE 12/12 passed`；`node --test test/rbac-wire-enforce.test.mjs` 3/3 pass；`node scripts/rbac-onboarding.mjs check --service wire --repos-root /Users/chengsishi/finddata` 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=285 errors=0 warnings=0`（scan 285/285 routes）。

## 判据口径

- `node --test test/rbac-wire-enforce.test.mjs` → `tests 3 / pass 3 / fail 0`。
- `node scripts/rbac-onboarding.mjs check --service wire` → `RBAC_ONBOARDING_CHECK OK services=1 actions=285 errors=0 warnings=1`（worktree 内无 `fd-wire` 扫描仓时 `scan=off` 警告，不阻断；带 `--repos-root /Users/chengsishi/finddata` 为 `warnings=0 scan=285/285 routes`）。
- `node scripts/rbac-wire-acceptance.mjs` → `WIRE_ENFORCE_ACCEPTANCE 12/12 passed`：shadow viewer GET plans 200 allow / viewer POST contact 202 落 `SHADOW-BLK` verdict=deny / operator POST contact 202 落 `SHADOW-OK` allow；enforce 670 条核心策略落库（active-core=670/670）、viewer GET plans 200 allow、viewer POST contact 403 `RBAC_DENIED` 且 `contact_messages` 无 `ENF-BLK`、operator POST 202 落 `ENF-OK`、无凭证 GET plans 401 `RBAC_IDENTITY_INVALID`、撤销即拒 403、恢复即放行 200。

## Non-goals

- 不改 `rbac/services/wire.json`、`scripts/rbac-proxy.mjs`、`scripts/rbac-wire-acceptance.mjs` 或上游 `fd-wire` 的运行时行为；
- 不改动已归档历史 change，不在本轮重新发布生产；
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。

## Impact

- 文档/规格：`product-blueprints/agent-rbac.yaml`（links + history v45）、`openspec/changes/agent-rbac-wire-enforce/*`、`openspec/specs/rbac-wire/spec.md`。
- 测试：`test/rbac-wire-enforce.test.mjs`（既有契约测试，不新增依赖）。