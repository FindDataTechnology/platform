# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/data-ontology.yaml` 为 `us-ont-kg-relation-query` 登记 `links.changes: [legal-kg-relation-query-evidence]` 并追加蓝图 history v12（17 story / version 12，不改故事正文与 `status: ready`）
- [x] 1.2 新增 `acceptance.yaml`（3 条 `command-succeeds` 声明绑定 `scripts/test-legal-kg-relation-stories.mjs --story us-ont-kg-relation-query --scenario acc-ont-relq-1/2/3`）与 `specs/legal-kg-relation-query-evidence/spec.md`
- [x] 1.3 冻结线上只读 MCP 回执 `evidence/fd-text-core-mcp-2026-12-28.json`：fd-prod `fd-text-core` pod（镜像 `sha-de5be63`，服务 4.2.11）`127.0.0.1:8000/mcp` 的 `tools/list`（26 工具）与 17 条 `tools/call` 原始回执，加部署镜像内进程 fake-backend（`graph_exists=false`）`missing_graph` 契约探针；凭证不入回执（2026-12-27 原抓取回执未随 pkt-022 入库，2026-12-28 从同镜像线上 pod 只读重抓并冻结，回执 `capture.note` 已注明）
- [x] 1.4 新增 `scripts/test-legal-kg-relation-stories.mjs`：3 条场景判据（关系方向与语义词表、provenance 三元组 + 时效标注、as_of 过滤、查无此实体空列表、`KG_INPUT_INVALID`、tools/list 六件 KG 工具、图缺失 `NOT_FOUND` + `missing_graph`），每条内置负例自证，并与两份 domains.json 及 market-catalog.json 声明面互证

## 2. 验证

- [x] 2.1 复跑 `node scripts/check-story-acceptance-decl.mjs legal-kg-relation-query-evidence` → `3 scenario declaration(s) valid`
- [x] 2.2 复跑 `node scripts/test-legal-kg-relation-stories.mjs --all` → 3 条场景均 `pass`
- [x] 2.3 通过 `node scripts/check-product-blueprint.mjs --strict product-blueprints/data-ontology.yaml`（17 story / version 12）与 `node scripts/check-product-blueprint.mjs changes --strict`
- [x] 2.4 通过 `openspec validate legal-kg-relation-query-evidence --strict`，并归档本 change、合并 spec 到 `openspec/specs/legal-kg-relation-query-evidence/spec.md`

## Workflow follow-up

- 归档时同步合并 `specs/legal-kg-relation-query-evidence/spec.md` 到 `openspec/specs/legal-kg-relation-query-evidence/spec.md`，并确认 goal-loop 扫描的 `change:legal-kg-relation-query-evidence` 缺口消失。