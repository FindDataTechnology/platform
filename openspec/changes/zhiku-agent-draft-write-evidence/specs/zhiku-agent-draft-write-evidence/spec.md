# Delta for zhiku-agent-draft-write-evidence

## Purpose

锁定 zhiku-knowledge 故事 `us-zk-agent-draft-write`（舰队产物落知库——agent 以草稿+来源写入，走审核）的三条验收场景口径与可复跑证据边界：复用本仓既有 `server/library-mcp.js` 的 `create_knowledge_page` 实现、`test/knowledge-agent-draft-write.test.mjs` 单测与 `scripts/test-zhiku-knowledge-stories.mjs` 场景探针（真实 stdio MCP 子进程 + 宿主真实路由 + 真实磁盘），不伪造未运行的探针或假归档。

## ADDED Requirements

### Requirement: agent 以 create_knowledge_page 写入草稿并带来源标识，未审核前检索不返回

装了 knowledge MCP 写工具的 harness SHALL 能通过 `create_knowledge_page` 写入 `{title, body, sourceRef, status: draft}`，工具返回页 id 且写入页 MUST 带 `status=draft` 来源标识（`frontmatter.source_ref` / `sources` / `promoted_from`）；`GET /api/knowledge/pages` MUST 能按该 id 列出页面且 `status=draft`；未审核前默认检索（REST `/api/knowledge/search` 与 MCP `search_library`）MUST NOT 返回该页，人工审核（`POST /api/knowledge/pages/:id/verify`）后才进入检索。工具 MUST 拒绝 `status` 非 `draft` 的写入请求。

#### Scenario: A1 写入返回页 id、pages 可见 draft、未审核前检索不返回

- **WHEN** 运行 `node scripts/test-zhiku-knowledge-stories.mjs --story us-zk-agent-draft-write --scenario A1`
- **THEN** 退出 0：`tools/list` 暴露 `create_knowledge_page`；真实 stdio MCP 子进程以 `{title, body, sourceRef, status: draft}` 调用后返回 `[id: …]`、`status=draft`、`trust=unverified`；`GET /api/knowledge/pages` 列出该 id 且 `status=draft`、`frontmatter.source_ref` 等于写入的 sourceRef；未审核前 REST 检索与 MCP `search_library` 均不返回该 id；人工 `verify` 后 `trust=human-reviewed` 且检索命中

### Requirement: 同一 sourceRef 再次写入幂等——更新既有页或返回既有 id，不产生重复页

同一来源标识（`sourceRef`）的草稿页已存在时，`create_knowledge_page` 再次写入 MUST 幂等：更新既有页（title/body  newest 值）并返回既有页 id（结果带 `duplicate=true`），MUST NOT 产生重复页；页数 MUST 只增加一次，`source_ref` 相同的页 MUST 唯一，且更新后状态仍为 `draft`。

#### Scenario: A2 同 sourceRef 二次写入返回既有 id 且不产生重复页

- **WHEN** 运行 `node scripts/test-zhiku-knowledge-stories.mjs --story us-zk-agent-draft-write --scenario A2`
- **THEN** 退出 0：首次写入创建页 id1；以同一 `sourceRef` 写入 v2 返回同一 id1 且结果含 `duplicate=true`；`GET /api/knowledge/pages` 页数只比写入前多 1，`source_ref` 匹配的页唯一（id=id1、title/body 已更新为 v2、status=draft）

### Requirement: 缺 sourceRef 拒绝并点名缺 source_ref（负例自证）

写入请求缺失或空白 `sourceRef` 时，`create_knowledge_page` MUST 拒绝（`isError=true`）并在错误文案中点名 `source_ref`，且 MUST NOT 创建任何页面（无来源的产物不许进知库）。

#### Scenario: A3 缺/空白 sourceRef 被拒绝且不落页

- **WHEN** 运行 `node scripts/test-zhiku-knowledge-stories.mjs --story us-zk-agent-draft-write --scenario A3`
- **THEN** 退出 0：缺 `sourceRef` 与仅空白 `sourceRef` 两次调用均 `isError=true` 且错误文本含 `source_ref`；调用前后 `GET /api/knowledge/pages` 页数不变，未出现「无来源日报」/「空白来源日报」页

### Requirement: 故事场景判据以可复跑探针执行为证据

`us-zk-agent-draft-write` 的三条场景判据 SHALL 由仓内可复跑命令（`node scripts/test-zhiku-knowledge-stories.mjs --story us-zk-agent-draft-write --scenario A1|A2|A3`）产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；不得以静态文案 grep 或假归档替代运行结果。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs zhiku-agent-draft-write-evidence`
- **THEN** 3 条场景声明 valid；`product-blueprints/zhiku-knowledge.yaml` 的 `us-zk-agent-draft-write` 的 `links.changes` 含 `zhiku-agent-draft-write-evidence` 且故事状态仍为 `draft`