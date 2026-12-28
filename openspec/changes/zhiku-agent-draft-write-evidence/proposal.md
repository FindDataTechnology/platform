---
lane: fix
stories:
  - us-zk-agent-draft-write
---

# Change: zhiku-agent-draft-write-evidence

## Why

`us-zk-agent-draft-write`（舰队产物落知库——agent 以草稿+来源写入，走审核）的已落地实现位于本仓 `server/library-mcp.js` 的 knowledge MCP 工具 `create_knowledge_page`（`toolCreateKnowledgePage`：强制 `sourceRef`、`status` 恒为 `draft`、同 `sourceRef` 幂等更新既有页并返回既有 id、写 `source_ref`/`sources`/`promoted_from` 来源标识、未审核前 `search_library` 与 REST 检索默认不返回）。行为已在 `test/knowledge-agent-draft-write.test.mjs` 以真实 stdio MCP 子进程 + 真实宿主机路由 + 真实磁盘覆盖三条场景，`scripts/test-zhiku-knowledge-stories.mjs` 也已按同一条真实路径补齐 `--story us-zk-agent-draft-write --scenario A1|A2|A3` 的可复跑场景判据。但蓝图故事 `product-blueprints/zhiku-knowledge.yaml` 的 `us-zk-agent-draft-write` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描仍把它判成 `no-carrier` gap，场景证据链无法闭合。

本 change 只补故事证据载体与场景声明（复用既有实现与真实可复跑探针），不改已经生效的 `create_knowledge_page` 实现与既有单测，不改既有故事正文与 `draft` 状态（不把故事标成 verified）。

## Stories

- `us-zk-agent-draft-write` — 舰队产物落知库——agent 以草稿+来源写入，走审核：装了 knowledge MCP 写工具的 harness 以 create_knowledge_page 写入 {title, body, sourceRef, status: draft}，返回页 id 且 GET /api/knowledge/pages 可见 status=draft、未审核前检索默认不返回（A1）；同 sourceRef 再次写入幂等更新既有页并返回既有 id、不产生重复页（A2）；缺 sourceRef 拒绝并点名 source_ref（A3）。

## What Changes

- 在 `product-blueprints/zhiku-knowledge.yaml` 的 `us-zk-agent-draft-write` 故事上登记 `links.changes: [zhiku-agent-draft-write-evidence]`（附实现指针注释），蓝图 version 5→6、updated 置 2026-12-29 并追加 history v6；故事正文、acceptance 文本与 `status: draft` 均不改。
- 扩展 `scripts/test-zhiku-knowledge-stories.mjs`：在保留 `us-zk-review-publish` A1/A2 的同时，新增 `--story us-zk-agent-draft-write --scenario A1|A2|A3` 三条场景判据，在真实临时 bundle + SQLite + loopback HTTP 上再真实 spawn `server/library-mcp.js` stdio 子进程跑 `create_knowledge_page` 全链路（`--all` 串行跑两条故事全部场景）。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将三条验收场景 A1 / A2 / A3 绑定到上述可复跑探针命令。
- 新增 `specs/zhiku-agent-draft-write-evidence/spec.md` 规格增量，锁住草稿+来源写入、幂等与缺来源拒绝三条口径，以及场景判据必须由可复跑探针给出真实读数的口径。
- 复跑 `node --test test/knowledge-agent-draft-write.test.mjs` 与三条场景判据（均 pass），把真实验证输出写入 sprint 变更摘要对象。

## Non-goals

- 不改 `server/library-mcp.js` 的 `create_knowledge_page` 实现与 `test/knowledge-agent-draft-write.test.mjs` 的既有用例；
- 不改 `scripts/test-zhiku-knowledge-stories.mjs` 既有 `us-zk-review-publish` A1/A2 判据与其命令行为；
- 不改 `product-blueprints/zhiku-knowledge.yaml` 的故事正文、acceptance 文本与 `draft` 状态，不把故事手改成 `verified`；
- 不改历史归档台账。

## Impact

- 文档：`product-blueprints/zhiku-knowledge.yaml`、`openspec/changes/zhiku-agent-draft-write-evidence/*`、`docs/tide/sprints/sprint-20261229-000715/pkt-030-change-summary/instance.json`。
- 测试：`scripts/test-zhiku-knowledge-stories.mjs`（新增三条场景判据）与既有 `test/knowledge-agent-draft-write.test.mjs`（3 条单测），无新增运行时依赖。