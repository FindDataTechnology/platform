---
lane: fix
stories:
  - us-yz-workspace-lifecycle
---

# yizuo workspace 归档与恢复证据：us-yz-workspace-lifecycle

## Stories

- `us-yz-workspace-lifecycle` — workspace 归档与恢复：数据不丢、成员可见。

## Why

`product-blueprints/yizuo.yaml` 的 `us-yz-workspace-lifecycle`（归档后默认列表隐藏、
成员访问得到「已归档」明确提示而非 404；恢复后团队、编制与历史运行记录完整回来）
在本仓已有实现与场景测试：

- 主站路由 `server/routes/fleets.js`（归档对成员读面返回 `workspace_archived` 提示、
  `GET /api/fleets` 默认列表过滤 archived、`POST /api/fleets/:id/restore` 从 archived 恢复，
  归档不删行，团队/编制/运行/回合/用量/周报原样保留）+ `server/routes/fleets-db.js`；
- facet 供应域 `facet/fleets-routes.js`、`facet/run-bridge-client.js`（linked workspace 的
  归档读面与 restore 跨域转发，失败 fail-closed）；
- 可执行测试 `test/fleet-workspace-lifecycle.test.mjs`（真实 express 路由 + 真实 sqlite）
  与 `test/facet-workspace-lifecycle.test.mjs`（facet 路由 + 真实 sqlite）。

但蓝图侧 `us-yz-workspace-lifecycle` 没有挂任何活跃/已归档载体 change，也没有场景级
可执行证据生产者（`acceptance.yaml` + `scripts/test-yizuo-stories.mjs` 探针入口），
实时缺口扫描因此持续把该故事列为 story gap。本 worktree（基线 4d8007f266）已核验
restore 路由与用量汇总调用的是 `requireWorkspaceOperator`（无悬空 `requireFleetOperator`
调用），故本 change 只补证据载体、探针与双侧登记，不重复实现业务逻辑。

## What Changes

1. `scripts/test-yizuo-stories.mjs` 增加 `us-yz-workspace-lifecycle.A1` / `.A2` 两条场景探针：
   分别以 `node --test --test-name-pattern=^A1` / `^A2` 过滤
   `test/fleet-workspace-lifecycle.test.mjs` 与 `test/facet-workspace-lifecycle.test.mjs`，
   断言每个文件至少执行到 1 条用例且无失败（两条场景各 3 条用例通过）。
2. 新增 `openspec/changes/yizuo-workspace-lifecycle-evidence/`：
   - `acceptance.yaml`：2 条 `command-succeeds` 场景声明（A1 / A2）；
   - `specs/yizuo-workspace-lifecycle-evidence/spec.md`：场景判据规格增量；
   - `proposal.md` / `tasks.md` / `tasks.yaml` / `.openspec.yaml`。
3. `product-blueprints/yizuo.yaml`：为 `us-yz-workspace-lifecycle` 登记
   `links.changes: [yizuo-workspace-lifecycle-evidence]`，version 5→6、updated 2026-12-28、
   追加 history v6 说明；故事正文、acceptance 与 `status: draft` 保持不变（不手改 verified）。

## 判据口径

- `node scripts/test-yizuo-stories.mjs --story us-yz-workspace-lifecycle --scenario A1`
  → `pass us-yz-workspace-lifecycle.A1`（A1 用例通过 3 条）
- `node scripts/test-yizuo-stories.mjs --story us-yz-workspace-lifecycle --scenario A2`
  → `pass us-yz-workspace-lifecycle.A2`（A2 用例通过 3 条）
- `node --test test/fleet-workspace-lifecycle.test.mjs test/facet-workspace-lifecycle.test.mjs`
  → `tests 8 / pass 8 / fail 0`
- `node scripts/check-story-acceptance-decl.mjs yizuo-workspace-lifecycle-evidence`
  → 2 scenario declaration(s) valid
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`
  → strict 通过
- `openspec validate yizuo-workspace-lifecycle-evidence --strict` → valid

## 非目标与证据边界

- 不改既有归档/恢复状态机语义（restore 默认 `paused`、归档不删行、成员读面 `workspace_archived` 提示）。
- 不把 `us-yz-member-roles`、`us-yz-audit-trail` 等其他 yizuo 故事塞进本 change。
- 不手改 blueprint 故事 status 为 verified；不改历史归档或台账。
