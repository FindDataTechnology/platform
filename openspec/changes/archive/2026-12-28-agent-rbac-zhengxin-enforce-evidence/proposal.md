---
lane: fix
stories:
  - us-rbac-zhengxin-enforce
---

# Change: agent-rbac-zhengxin-enforce-evidence

## Why

`us-rbac-zhengxin-enforce` 的实现与可复跑验收已经落地在基线 `6f31d2aa0c`：`rbac/services/zhengxin.json` 为 `mode=enforce` / `rollout.stage=enforce` / `identity.require=true` / `identity.audience=zhengxin` / `guard.unmatched=deny`（20 动作、6 角色），`scripts/rbac-zhengxin-acceptance.mjs` 真起真实 fd-zhengxin（8106，临时个人层 SQLite `personal.db` + `FDZX__AUTH_DEV_TOKENS=token1=user_a` 业务 Bearer）+ 独立 Facet 裁决点（3182，策略面落 tide 库隔离 schema `zhengxin_acceptance`，结束 drop）+ rbac-proxy（3197），自动落库团队授权 + viewer 9 / operator 19 / admin 20 共 48 条核心角色策略并走 shadow → enforce；`test/rbac-zhengxin-enforce.test.mjs` 锁定清单、48 条策略模板、验收脚本 13 项检查与 A3 onboarding 口径（上一批 pkt-023 落地的验收脚本与契约测试）。

但该批次只落地了实现与测试，蓝图故事 `us-rbac-zhengxin-enforce` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 实时缺口扫描因此仍把它列为 story gap（`linked changes: (none)` / `无活跃/已归档载体 change`），声明覆盖与执行证据链无法闭合。

本 change 只补故事证据载体（change + `acceptance.yaml` + 规格增量 + `links.changes` 登记），复跑既有真实验收与契约测试确认行为未漂移，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-zhengxin-enforce` — 政心 fd-zhengxin 个人层状态写接口复用 RBAC 代理切 enforce：在带业务 Bearer 鉴权与个人层 SQLite 的真实服务上验证「读 allow、未授权写 403 且状态不变、授权写 200 落库」，证明代理 enforce 对状态写接口和业务鉴权层都成立。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-zhengxin-enforce` 故事上登记 `links.changes: [agent-rbac-zhengxin-enforce-evidence]`（`status: ready` 保持不变），蓝图 `version: 50 → 51` 并追加 `history` v51。
- 新增 change 级 `acceptance.yaml`，用 `command-succeeds` 绑定 `node --test test/rbac-zhengxin-enforce.test.mjs`（A1/A2）与 `node --test test/rbac-zhengxin-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service zhengxin`（A3），声明覆盖 `us-rbac-zhengxin-enforce.A1/A2/A3`。
- 新增 `specs/rbac-zhengxin/spec.md` 规格增量并同步 `openspec/specs/rbac-zhengxin/spec.md`，锁住 20 动作 / 6 角色、viewer 9 / operator 19 / admin 20 共 48 条核心策略模板、真实上游验收脚本的 13 项检查与 `BLOCKED(needs-environment)` 边界。
- `docs/rbac-service-onboarding.md` §6.7 补充故事证据载体说明；复跑 `node scripts/rbac-zhengxin-acceptance.mjs` 输出 `ZHENGXIN_ENFORCE_ACCEPTANCE 13/13 passed`。

## 判据口径

- `node scripts/rbac-zhengxin-acceptance.mjs` → `ZHENGXIN_ENFORCE_ACCEPTANCE 13/13 passed`（本机真起 fd-zhengxin 8106（临时个人层 SQLite + `FDZX__AUTH_DEV_TOKENS=token1=user_a`）+ Facet 3182 + rbac-proxy 3197，在 tide 库隔离 schema `zhengxin_acceptance` 落团队授权 `zhengxin-acceptance` + 48 条核心策略并走 shadow → enforce，结束自动 drop schema：shadow viewer GET `/api/v1/me` 200 allow、viewer PUT `/api/v1/judgment/prefs` 200 转发 `statistical=false` verdict=deny mode=shadow、operator PUT 200 allow `personal=false`；enforce 48/48 落库、viewer GET 200 allow、viewer PUT 403 `RBAC_DENIED` 且 `means=true` 不变、operator PUT 200 allow 且 `personal=true`、无 RBAC 凭证 401 `RBAC_IDENTITY_INVALID` / reasonCode `RBAC_IDENTITY_REQUIRED`、撤销即拒 403 恢复同 ID 即放行 200；RBAC 放行但缺业务 Bearer 上游仍 401 `missing bearer token`，两层鉴权正交）。
- `node --test test/rbac-zhengxin-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`。
- `node scripts/rbac-onboarding.mjs check --service zhengxin --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=20 errors=0 warnings=0`（`zhengxin [external/enforce] action=20 roles=6 scan=20/20 routes`）；全量 check `services=22 actions=2179 errors=0 warnings=2`（两条 warn 为无关的 facet-host 内部扫描提示与 zhiyantai 扫描仓缺失），`enforce` 覆盖 22/22 含 `zhengxin`。

## Non-goals

- 不改 `rbac/services/zhengxin.json`、`scripts/rbac-proxy.mjs`、`scripts/rbac-zhengxin-acceptance.mjs`、`test/rbac-zhengxin-enforce.test.mjs` 或上游 `fd-zhengxin` 的运行时行为；
- 不改动已归档历史 change，不在本轮重新发布生产；
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。

## Impact

- 规格/文档：`openspec/changes/agent-rbac-zhengxin-enforce-evidence/*`、`openspec/specs/rbac-zhengxin/spec.md`、`product-blueprints/agent-rbac.yaml`（links + version 51 + history v51）、`docs/rbac-service-onboarding.md`（§6.7 故事证据载体说明）、`docs/tide/sprints/sprint-20261228-131411/pkt-015-change-summary/instance.json`。