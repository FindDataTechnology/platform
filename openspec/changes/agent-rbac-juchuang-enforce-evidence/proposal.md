---
lane: fix
stories:
  - us-rbac-juchuang-enforce
---

# Change: agent-rbac-juchuang-enforce-evidence

## Why

`us-rbac-juchuang-enforce` 的实现与可复跑验收已在上一批工作包（`sprint-20261228-122956` pkt-016，提交 `32f8ebb9bb`）落地：`rbac/services/juchuang.json` 为 `mode=enforce` / `rollout.stage=enforce` / `identity.require=true` / `guard.unmatched=deny`（77 动作、7 角色），`scripts/rbac-juchuang-acceptance.mjs` 真起真实 fd-juchuang（8105，临时 SQLite + `FD_JUCHUANG_AUTH_DEV_TOKENS=token1=user_a`）+ 独立 Facet 裁决点（3182）+ rbac-proxy（3196），自动落库 viewer 39 / operator 73 / admin 77 共 189 条核心角色策略并走 shadow → enforce；`test/rbac-juchuang-enforce.test.mjs` 锁定清单、189 条策略模板与验收脚本检查项。

但该批次只落地了实现与测试，蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 的实时缺口扫描因此仍把 `us-rbac-juchuang-enforce` 列为 story gap，声明覆盖与执行证据链无法闭合。

本 change 只补故事证据载体（change + `acceptance.yaml` + 规格增量 + `links.changes` 登记），复跑既有真实验收与契约测试确认行为未漂移，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-juchuang-enforce` — 带业务 Bearer 鉴权的剧创 fd-juchuang 复用 RBAC 代理切 enforce，验证 RBAC 身份层与业务鉴权层正交、代理接入不改业务鉴权代码。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-juchuang-enforce` 故事上登记 `links.changes: [agent-rbac-juchuang-enforce-evidence]`（`status: ready` 保持不变），并追加蓝图 history v48。
- 新增 `acceptance.yaml`，用 `command-succeeds` 绑定 `node --test test/rbac-juchuang-enforce.test.mjs`（A1/A2）与 `node --test test/rbac-juchuang-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service juchuang`（A3），声明覆盖 `us-rbac-juchuang-enforce.A1/A2/A3`。
- 新增 `specs/rbac-juchuang/spec.md` 规格增量并同步 `openspec/specs/rbac-juchuang/spec.md`，锁住 77 动作 / 7 角色、viewer 39 / operator 73 / admin 77 共 189 条核心策略模板、真实上游验收脚本的 13 项检查与 `BLOCKED(needs-environment)` 边界。
- `docs/rbac-service-onboarding.md` §6.6 补充故事证据载体说明；复跑 `node scripts/rbac-juchuang-acceptance.mjs` 输出 `JUCHUANG_ENFORCE_ACCEPTANCE 13/13 passed`。

## 判据口径

- `node scripts/rbac-juchuang-acceptance.mjs` → `JUCHUANG_ENFORCE_ACCEPTANCE 13/13 passed`（本机真起 fd-juchuang 8105 + Facet 3182 + rbac-proxy 3196，临时 SQLite 自动建表，在 tide 库隔离 schema `juchuang_acceptance` 落团队授权 + 189 条核心策略并走 shadow → enforce，结束自动 drop schema）。
- `node --test test/rbac-juchuang-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`。
- `node scripts/rbac-onboarding.mjs check --service juchuang --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=77 errors=0 warnings=0`（`juchuang [external/enforce] actions=77 roles=7 scan=77/77 routes`）；全量 check `services=22 actions=2177 errors=0 warnings=2`（两条 warn 为无关的 facet-host 内部扫描提示与 zhiyantai 扫描仓缺失），`enforce` 覆盖 22/22 含 `juchuang`。

## Non-goals

- 不改 `rbac/services/juchuang.json`、`scripts/rbac-proxy.mjs`、`scripts/rbac-juchuang-acceptance.mjs`、`test/rbac-juchuang-enforce.test.mjs` 或上游 `fd-juchuang` 的运行时行为；
- 不改动已归档历史 change，不在本轮重新发布生产；
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。

## Impact

- 规格/文档：`openspec/changes/agent-rbac-juchuang-enforce-evidence/*`、`openspec/specs/rbac-juchuang/spec.md`、`product-blueprints/agent-rbac.yaml`（links + history v48）、`docs/rbac-service-onboarding.md`（§6.6 故事证据载体说明）。