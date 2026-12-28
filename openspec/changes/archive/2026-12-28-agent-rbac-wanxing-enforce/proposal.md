---
lane: fix
stories:
  - us-rbac-wanxing-enforce
---

# Change: agent-rbac-wanxing-enforce

## Why

`us-rbac-wanxing-enforce` 的实现与真实复跑验收已经落地：`rbac/services/wanxing.json` 为 enforce（86 动作、7 个角色，`identity.require=true`、`guard.unmatched=deny`），`scripts/rbac-wanxing-acceptance.mjs` 真起真实 fd-wanxing Express facade（8143，dummy 上游依赖 + `WANXING_CONSOLE_TOKEN`）+ 独立 Facet 裁决点（3177）+ rbac-proxy（3212），自动落库 212 条核心角色策略并走 shadow → enforce；`test/rbac-wanxing-enforce.test.mjs` 锁定清单、212 条核心策略模板与验收脚本检查项。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 的实时缺口扫描因而持续把它列为 story gap，声明覆盖与执行证据链无法闭合。

本 change 只补故事证据载体与可复跑验收契约，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-wanxing-enforce` — wanxing Express facade 切 enforce，验证 status 读 allow、未授权控制台写 403 与 operator 越过 RBAC 到达上游身份闸。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-wanxing-enforce` 故事上登记 `links.changes: [agent-rbac-wanxing-enforce]`（`status: ready` 保持不变），并追加蓝图 history v44。
- 新增 `acceptance.yaml`，用 `command-succeeds` 绑定 `node --test test/rbac-wanxing-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service wanxing`，声明覆盖 `us-rbac-wanxing-enforce.A1` 场景。
- 新增 `specs/rbac-wanxing/spec.md` 规格增量并同步 `openspec/specs/rbac-wanxing/spec.md`，锁住 86 动作 / 7 角色、viewer 45 / operator 81 / admin 86 共 212 条核心策略模板、真实上游验收脚本的 11 项检查与 Logto `BLOCKED(needs-environment)` 边界。
- 记录本轮真实复跑结果：`node scripts/rbac-wanxing-acceptance.mjs` 输出 `WANXING_ENFORCE_ACCEPTANCE 11/11 passed`；控制台写落库闭环仍待 Logto 部署者身份环境，如实标注 `BLOCKED(needs-environment)`。

## 判据口径

- `node --test test/rbac-wanxing-enforce.test.mjs` → `tests 3 / pass 3 / fail 0`。
- `node scripts/rbac-onboarding.mjs check --service wanxing` → `RBAC_ONBOARDING_CHECK OK services=1 actions=86 errors=0 warnings=1`（worktree 内无 `fd-wanxing` 扫描仓时 `scan=off` 警告，不阻断）。
- `node scripts/rbac-wanxing-acceptance.mjs` → `WANXING_ENFORCE_ACCEPTANCE 11/11 passed`：shadow viewer GET status 200 allow / viewer POST 转发上游 403 verdict=deny / operator POST 上游 403 verdict=allow；enforce 212 条核心策略落库（viewer 45 / operator 81 / admin 86）、viewer GET 200 allow、viewer POST 403 `RBAC_DENIED`、operator POST 越过 RBAC 到上游身份闸 403（`the ops token carries no identity`）、仅带 RBAC 凭证缺控制台令牌放行到上游仍 401、无凭证 401、撤销即拒 403、恢复即放行 200；控制台写落库 `BLOCKED(needs-environment)`（待 Logto 环境）。

## Non-goals

- 不改 `rbac/services/wanxing.json`、`scripts/rbac-proxy.mjs`、`scripts/rbac-wanxing-acceptance.mjs` 或上游 `fd-wanxing` 的运行时行为；
- 不改动已归档历史 change，不在本轮重新发布生产；
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。

## Impact

- 文档/规格：`product-blueprints/agent-rbac.yaml`（links + history v44）、`openspec/changes/agent-rbac-wanxing-enforce/*`、`openspec/specs/rbac-wanxing/spec.md`。
- 测试：`test/rbac-wanxing-enforce.test.mjs`（既有契约测试，不新增依赖）。