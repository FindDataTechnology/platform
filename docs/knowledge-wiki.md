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

## 策展导入、地图与周报（iteration 2）

```bash
# 只导入 docs/、docs/adr/、CONTEXT.md + 显式点名的 spec
node scripts/knowledge-import.mjs . <bundleDir> --specs knowledge-wiki,knowledge-authoring

# 改名（可选在旧 id 留 deprecated 跳转页）
curl -X POST .../api/knowledge/pages/notes/a/rename -d '{"to":"notes/a2","keepStub":true}'

# 手动跑一次周报（正常由 cell 内每周一 09:00 调度）
curl -X POST .../api/knowledge/digest/run
```

- `index.md` 是生成物：按 space + type 列出全部 concept；不要手改。作者地图放普通页（type: Index）。
- 周报：`KNOWLEDGE_DIGEST_CRON`（默认 `0 9 * * 1`）、`KNOWLEDGE_DIGEST_TZ`、`KNOWLEDGE_REVIEW_AGE_DAYS`（默认 14）、`KNOWLEDGE_DIGEST_WEBHOOK_URL`（Mattermost 兼容）；缺 webhook 只记 degraded，不算 delivered。
- 运行台账在 `knowledge_digests`（ok/delivered/summary），基线取最后一次 `ok=1`。
- 改名会重写全 bundle 指向旧 id 的 Markdown 链接（保留锚点与外链）。

## 可复核计算（Attested Computation）

```yaml
---
type: Attested Computation
title: 知识库概念总数
runtime: bundle-stats
computation: bundle.concept-count
generated: { by: "human:alice", at: "2026-12-01T00:00:00Z" }
---
值见下方运行结果。
```

- 页面只能引用服务端 registry 里的计算 id；不能提供 SQL/shell/URL/JS。
- `runtime: daas` 是受控连接器 runtime：概念写 `computation: daas.<indicator>` 并在 `parameters` 里声明参数；indicator 必须在 `KNOWLEDGE_DAAS_ALLOWLIST` 内，执行器只发固定的 `GET <KNOWLEDGE_DAAS_URL>/indicators/<indicator>`（参数只作 query 值），重跑一次比对 digest 才算 `attested`。
- 连接器配置：`KNOWLEDGE_DAAS_URL` + `KNOWLEDGE_DAAS_TOKEN` + `KNOWLEDGE_DAAS_ALLOWLIST`（逗号分隔），可选 `KNOWLEDGE_DAAS_TIMEOUT_MS`（默认 10000）。三项缺任一 → 仍返回 `runtime_unavailable`，不发请求（ships dark）。
- 运行会写 `knowledge_attestations` 审计；确定性 attester 重算并比对 digest，`attested` 才代表通过。
- 检索命中会带 `attested` / `computedAt`。内置 runtime：`bundle.concept-count`、`bundle.type-count`、`bundle.trust-count`、`bundle.link-count`。

## Bundle 导出 / 导入

- `GET /api/knowledge/export`：确定性的 `.tar.gz`（同一 bundle 两次导出字节一致）。
- `POST /api/knowledge/import?mode=skip|overwrite`，`Content-Type: application/gzip`：
  - 先校验全部条目（绝对路径/`..`/非 `.md`/超限一律整包拒绝，零写入）；
  - 默认 `skip`：同 id 同字节跳过；同 id 不同字节整包拒绝；`overwrite` 才替换；
  - 成功后会重建索引并重新生成 `index.md`，返回 imported/skipped/refused 报告。
- 工作区「导出 / 导入」按钮即这两个接口；导入被拒会显示原因，列表不变。

## 智语房间来源（草稿待审）

`POST /api/zhiyu/rooms/:id/messages/:seq/promote` 是一次**显式**人工动作：把房间的一条结论/报数行写成 `status: draft` 的概念，来源固定为 `zhiyu:<roomId>/<seq>`，正文记参与者；不写 `verified` 事件，直接进入待审队列（`unverified`，人审后才升级信任档）。重复提升同一来源且正文未变时文件字节不变；正文变化则原地更新并刷新生成时间。非房间成员对不可读行一律 404，不确认房间或结论存在。这里与 `/api/memory/promote` 的 `memory:<path>` 形状一致，只是读取面换成房间消息。
