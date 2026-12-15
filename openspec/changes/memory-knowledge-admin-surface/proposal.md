story: none
story_exempt_reason: "记忆/知识管理 pack 升级（技能+探针）——机制面，skip_specs；产品故事由知识覆盖蓝图另行承接"
---

# Proposal: memory-knowledge-admin-surface — 永忆/知库从「只挂导航」升级为「带管理技能的 pack」

> 用户 goal 12-15：「优化 skills、mcp cli 和可视化面板，让人和 agent 都能快速管理」。

## Why（入口有了，管理知识没人教）

1. **两个 pack 只是入口壳**：`packs/memory/manifest.json`（永忆）与 `packs/knowledge/manifest.json`（知库）
   各只有 1 条 nav surface + 1 条 instructions，**skills 数组为空**——装了 pack 的 agent
   拿到一个导航项，却不知道如何分区、如何临时开放、如何查岗位 scope。
2. **机制全部就位**（12-15 实测）：永忆 `d/<pack>/<agent>` 私有 + `d/<pack>` 共享（grants
   token×scope×r/rw）、feed key `--expires-at` 临时开放、Portal `/portal` 记忆入口 tab；
   知库 `knowledge` CLI + feeds API（`POST /api/knowledge/feeds {expiresAt}`，
   注意 CLI **无** feed 子命令）；岗位 scope 数据在
   `fleet-packs/tide/tide-coding-roles/memory-scopes.json`（tide-role-memory-scope 1.1 产物）。
   缺的不是能力，是**把能力写成 agent 可执行的操作手册**。
3. **没有探针**：管理面的三块（永忆服务面、知库 feeds 面、scope 数据文件）坏了没人知道。

## What Changes

1. **`packs/memory` 增技能 `memory-admin`**（`skills/memory-admin/SKILL.md` + manifest 声明）：
   三层模型（own→pack shared→全库）与对应命令（`yongyi token mint --kind agent --namespace d/<pack>/<agent>`、
   grant 语义）；临时开放唯一正确形态（`yongyi feed create ... --expires-at`）与负例
   （给 person token / 不设过期）；Portal 读面（`/portal` 记忆入口 tab）；MCP 工具面
   （memory_query/recent/page/overview/handoff）；「先查再开」纪律。
2. **`packs/knowledge` 增技能 `knowledge-admin`**：检索（CLI `knowledge search`/MCP search）、
   写入与审核（REST review/accept）、对外发布（publish-public 两态）、临时开放
   （feeds API + `expiresAt`——明说 CLI 暂无 feed 子命令，给 curl 配方）、
   壹座读面（`/knowledge`）；scope gate（fleetContext knowledge.types）指向
   knowledge-coverage-for-fleets 的机制。
3. **新探针 `scripts/probe-memory-knowledge-admin.mjs`**：永忆 `/healthz`+`/portal`+`/feeds`、
   知库 feeds 路由存在性（读 src 而非起服务）、memory-scopes.json 结构（七岗位、project
   前缀、白名单路径真实存在）。三态 rc（0/1/2）。
4. **不做**：不改 fd-memory/fd-knowledge 仓（各有在途改动）；不给 knowledge CLI 加
   feed 子命令（跨仓另立）；Portal 岗位 scope 视图（fd-memory 仓内另立）。

## 判据（每条带负例）

1. `node scripts/check-skill-structure.mjs --pack packs/memory --pack packs/knowledge` rc=0；
   负例：技能里写 `knowledge feed list`（不存在的命令）必须被审岗判掉——判据二是
   人工审核项，review 卡声明。
2. 探针纯逻辑注测三态（全通 0 / 断面 1 点名 / 不可判 2）；真跑本地 rc=0
   （永忆 49375 常驻）。负例：memory-scopes.json 删一岗位键 → rc=1 且点名。
3. `npx openspec validate memory-knowledge-admin-surface --strict` 过。
