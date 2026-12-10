# Pack 侧变更（外部仓，未提交）

`fleet-packs` 是独立 git 仓（branch `main`，`ahead 1 / behind 10`，工作树含其他 lane 改动），不在本轮“只在 paas `integrate/tide` 提交并 push”的范围内，因此两个 manifest 的改动**未提交**。为防工作树被其他 lane 覆盖，完整 diff 存在本目录 `pack-changes.patch`。

## 应用

```bash
cd /Users/chengsishi/finddata/fleet-packs
git apply /Users/chengsishi/finddata/openspec/changes/tide-v2-task-lease-acp-workers/notes/pack-changes.patch
```

## 改动点

### `tide/tide-coding-roles/manifest.json`

- 六个 agent 都加 `resources.skills=["tide-openspec-workflow"]`、`resources.mcpServers=["fd-memory"]`、`resources.mcpTools`（按职责收窄）：
  - `tide-dispatch` / `tide-proposer` / `tide-implementer` / `tide-steward`：`memory_query, memory_read_page, memory_write_page`
  - `tide-reviewer`：`memory_query, memory_read_page`（无写）
  - `tide-verifier`：`memory_query, memory_read_page, memory_write_page`
- `skills` 内联 `tide-openspec-workflow` 正文（frontmatter + 八节），来源 `notes/tide-openspec-workflow.md`。
- `tide-implementer` 加 `serving={"protocol":"a2a","harness":"claude-code"}`；harness-catalog 里 `claude-code` 的 `verified.execute="full"`。

### `tide/tide-coding-fleet/manifest.json`

- `fleet.orchestration` 改为 `{"mode":"supervisor","edges":[]}`：0 条 handoff，supervisor 隐式 all→all dispatch（6 成员 = 30 条 dispatch 边，none 为 handoff）。
- `tide-implementer` 成员加 `concurrency=4`、`workbench="auto"`、`harness="claude-code"`：1 conductor + N ACP worker（N=4）的成员级表达。
- 六个权限成员保留（不删成员，权限标签不合并）。

## 校验（2026-12-08）

```bash
cd /Users/chengsishi/finddata/fleet-packs
python3 tooling/validate_manifest.py tide/tide-coding-roles/manifest.json
# ✓ manifest.json (skills 1 / mcp 1 / agents 6)
python3 tooling/validate_manifest.py tide/tide-coding-fleet/manifest.json
# ✓ manifest.json (skills 0 / mcp 1 / agents 0)
python3 tooling/check_tool_names.py tide/tide-coding-roles/manifest.json
# 已核工具名 22 个，不在册 0 个；✅ 全部在册
```

唯一警告：`registry has no server 'fd-memory' — allowTools 未校验`（本地 registry 投影缺 fd-memory，不是 manifest 错误）。

## 发布门负例

`server/tide-topology.test.js` 六例：正例 6 成员/0 handoff/3 preset 通过；加回一条 handoff → `TIDE_FLEET_HANDOFF_FORBIDDEN`；pipeline → `TIDE_FLEET_MODE`；删技能 → `TIDE_ROLE_SKILL_MISSING`；越权工具 → `TIDE_ROLE_MCP_TOOLS_WIDEN`；角色双映射 → `TIDE_RUNTIME_PRESETS`。

## 解除条件

主仓 owner 授权 `fleet-packs` 单独提交/推送后，把本 patch 落到 `main` 并发布 registry；或改为发布制品由 registry 消费。当前状态记为 BLOCKED_EXTERNAL，不冒充已提交。
