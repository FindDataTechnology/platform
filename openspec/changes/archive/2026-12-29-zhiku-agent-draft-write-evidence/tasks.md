# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/zhiku-knowledge.yaml` 为 `us-zk-agent-draft-write` 登记 `links.changes: [zhiku-agent-draft-write-evidence]` 并追加蓝图 history v6（version 5→6，updated 2026-12-29；不改故事正文与 draft 状态）
- [x] 1.2 扩展 `scripts/test-zhiku-knowledge-stories.mjs` 支持 `--story us-zk-agent-draft-write --scenario A1|A2|A3`（真实 stdio MCP 子进程 `server/library-mcp.js` + 宿主真实路由 + 真实磁盘；保留 `us-zk-review-publish` A1/A2 行为）
- [x] 1.3 新增 `acceptance.yaml` 与 `specs/zhiku-agent-draft-write-evidence/spec.md`，以真实可跑命令声明覆盖 A1 / A2 / A3

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-zhiku-knowledge-stories.mjs --story us-zk-agent-draft-write --scenario A1` / `A2` / `A3`，三条均 `pass`
- [x] 2.2 复跑 `node scripts/test-zhiku-knowledge-stories.mjs --all`（两条故事 A1+A2 与 A1+A2+A3 均 pass）与 `node --test test/knowledge-agent-draft-write.test.mjs`（3/3 pass）
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs zhiku-agent-draft-write-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/zhiku-knowledge.yaml` 与 `openspec validate zhiku-agent-draft-write-evidence --strict`

## Workflow follow-up

- 归档时合并 `specs/zhiku-agent-draft-write-evidence/spec.md` 到 `openspec/specs/zhiku-agent-draft-write-evidence/spec.md`，并确认 Goal Loop 扫描不再出现 `us-zk-agent-draft-write` 缺口。