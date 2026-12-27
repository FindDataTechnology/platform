---
lane: fix
stories:
  - us-rbac-edu-lti-enforce
---

# Change: agent-rbac-edu-lti-enforce

## Why

`us-rbac-edu-lti-enforce` 的实现与真实复跑验收已经落地：`rbac/services/edu-lti.json` 为 enforce（3 条 LTI 路由、6 个角色），`scripts/rbac-edu-lti-acceptance.mjs` 真起真实上游 `edu_assembly.lti.app`（8142）+ 独立 Facet 3176 + rbac-proxy 3211，落库 7 条核心角色策略并走 shadow → enforce；`test/rbac-edu-lti-enforce.test.mjs` 锁定清单、策略模板与验收检查项。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap，声明覆盖与执行证据链无法闭合。

本 change 只补故事证据载体与可复跑验收契约，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-edu-lti-enforce` — edu-lti LTI 入口路由切 enforce 并以真实上游复跑验收。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-edu-lti-enforce` 故事上登记 `links.changes: [agent-rbac-edu-lti-enforce]`（status 保持 ready），并追加蓝图 history v41。
- 新增 `acceptance.yaml`，用 `command-succeeds` 绑定 `node --test test/rbac-edu-lti-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service edu-lti`，声明覆盖故事 A1 场景。
- 新增 `specs/rbac-edu-lti/spec.md` 规格增量并同步 `openspec/specs/rbac-edu-lti/spec.md`，锁住三条 LTI 路由、7 条核心角色策略、真实上游验收脚本与真实 IdP 的 BLOCKED(needs-environment) 边界。
- 记录本轮真实复跑结果：`node scripts/rbac-edu-lti-acceptance.mjs` 输出 `EDU_LTI_ENFORCE_ACCEPTANCE 11/11 passed`（真实 IdP 登录闭环仍因缺 JWKS 标 BLOCKED(needs-environment)）。

## Non-goals

- 不改 `rbac/services/edu-lti.json`、`scripts/rbac-proxy.mjs` 或上游 `fd-industry-data` 的运行时行为；
- 不改动已归档历史 change，不在本轮重新发布生产；
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。

## Impact

- 文档：`product-blueprints/agent-rbac.yaml`、`openspec/changes/archive/2026-12-28-agent-rbac-edu-lti-enforce/*`、`openspec/specs/rbac-edu-lti/spec.md`。
- 测试：`test/rbac-edu-lti-enforce.test.mjs`（既有契约测试，不新增依赖）。