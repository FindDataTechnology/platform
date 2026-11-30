# 知识库 Wiki（OKF v0.3）

本平台的知识页采用 Google 的 [Open Knowledge Format (OKF) v0.3](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md)：一个目录的 Markdown 文件，YAML frontmatter，`type` 是唯一必填键。

## 存储与索引

```
PLATFORM_DATA_DIR/knowledge/          # 真源（或 KNOWLEDGE_DIR 覆盖）
  index.md                            # 可选：渐进披露地图（保留名，不是 concept）
  log.md                              # 可选：变更历史（保留名）
  decisions/refund.md                 # concept id = decisions/refund
  sources/<docId>.md                  # 入库文档的只读投影，不复制正文
        │
        ▼
SQLite（可重建）: knowledge_pages / knowledge_links / knowledge_fts / knowledge_fts_v2 / knowledge_vectors
```

- 删除派生表后重启会从 Markdown 重建索引（`POST /api/knowledge/reindex` 也可手动触发）。
- 一个 `.md` 没有 frontmatter 或没有 `type` 就不是 concept，读取时跳过，不影响其余页面。
- 链接用标准 Markdown 链接；相对路径从当前文件解析，`/` 开头从 bundle 根解析。反链由链接反推。

## 信任档（人审 vs 未审）

```yaml
generated: { by: "agent:knowledge-writer/1.0", at: "2026-11-30T10:00:00Z" }
verified:
  - { by: "human:alice", at: "2026-12-01T09:00:00Z" }
  - { by: "process:nightly-check", at: "2026-12-01T02:00:00Z" }
status: stable            # draft | stable | deprecated
stale_after: "2027-03-01T00:00:00Z"
superseded_by: /decisions/refund-v2.md   # 仅 deprecated 时使用
sources:
  - id: doc-abc
    resource: /sources/doc-abc.md
```

信任档不存储，读取时按 `verified.at >= generated.at` 现算：

| 条件 | 档位 |
|---|---|
| 没有 current 验证事件 | `unverified` |
| 只有非 `human:` 的 current 事件 | `machine-confirmed` |
| 有 `human:<id>` 的 current 事件 | `human-reviewed` |

因此 **agent 在人审后改写正文，`generated.at` 变新，旧的人审自动失效**，页面回到审核队列。只有 `human:` actor 能给人审档；`team:` / `process:` / `agent` 都不行。

## 接口

REST：

- `GET /api/knowledge/pages` / `GET /api/knowledge/pages/:id`
- `POST /api/knowledge/pages` / `PUT /api/knowledge/pages/:id` / `DELETE ...`
- `POST /api/knowledge/pages/:id/verify`（需要登录身份）
- `POST /api/knowledge/pages/:id/links`
- `GET /api/knowledge/health`、`GET /api/knowledge/types`、`POST /api/knowledge/reindex`

MCP（library server，同一进程/边界）：

| 工具 | 作用 |
|---|---|
| `search_library` | 文档 chunk + concept 命中，concept 带 `id/title/type/status/trust/stale` |
| `read_page` | 整页正文 + frontmatter + 反链 |
| `write_page` | agent 写草稿（`generated.by`，新页 `status: draft`）；不能写 `verified` |
| `verify_page` | 仅 `LIBRARY_HUMAN_ACTOR=human:<id>` 时可调用 |
| `link_pages` | 加/删链接，反链自动更新 |

检索复用现有 FTS5 + trigram（中文子串）+ 可选向量 + RRF；额外做 1 跳链接扩展，并把 `deprecated` 解析到 `superseded_by`、`stale_after` 降权、信任档作为近似命中的次序先验。没有 embedding provider 时只走词法 + 结构，仍可用。

## 生命周期导入与健康

```bash
node scripts/knowledge-import.mjs .            # docs/ + docs/adr/ + openspec/specs/**/spec.md + CONTEXT.md
node knowledge-lint.js <bundleDir> [--max-warnings N] [--json]
```

导入是幂等的（按 `sources[].resource` 认源；未变则文件字节不变）。lint 规则：错误 = 缺 `type` / frontmatter 不可解析；警告 = 缺 `description`、断链、孤儿、过期、agent 生成未人审、deprecated 无替代页。CI 用退出码：有错误或警告超阈值即非零。

## 运维注意

- 桌面 / 单用户：`AUTH_MODE != forward_auth` 时审核身份落为 `human:local`。
- 云端：REST 审核要求登录身份；MCP `verify_page` 需要宿主注入 `LIBRARY_HUMAN_ACTOR`。
- bundle 目录只读时写操作报错但读取/检索继续；不会拖垮文档库。
- 删除派生表即可回滚索引；Markdown 与原始文档互不影响。
