# Tasks: zhiku-review-publish-evidence

## 1. 故事证据载体

- [x] 1.1 修复宿主存储端口与迁移：`db.js` 的 `recordKnowledgeCitations` 保留 `via='ignore'`（不再压成 `'search'`），新增 v160 迁移在旧 `knowledge_citations` 表上重建以放开 `CHECK (via IN ('search', 'cite', 'ignore'))`（保留既有行与索引，已含 `'ignore'` 的建表 DDL 幂等跳过）；`scripts/platform-pg-migrate.sql` 的 PG 基线 CHECK 同步允许 `ignore`
- [x] 1.2 面板显式入口：`packages/core/src/api/knowledge-api.ts` 新增 `getKnowledgePublicHealth` / `listPublicKnowledgePages` / `publishKnowledgePagePublic` / `unpublishKnowledgePagePublic`；`web/src/components/knowledge/KnowledgeWorkspace.tsx` 页详情对自有页展示对外发布状态与「对外公开」/「撤销对外」动作（未配置 `KNOWLEDGE_PUBLIC_DIR` 时禁用并说明），打/撤走 `ConfirmDialog` 显式确认，成功后刷新状态、失败 toast 报错；补 zh-CN/en/ja/fr/es 五语言 `common.json` 文案
- [x] 1.3 场景证据与登记：新增 `scripts/test-zhiku-knowledge-stories.mjs`（真实宿主路由注册 `PLATFORM_KNOWLEDGE_INPROC=1` → `server/routes/knowledge.js` → fd-knowledge HTTP，在真实临时 bundle + SQLite + loopback HTTP 上跑 A1/A2，`--all` 串行跑两条）；新增 `test/knowledge-review-ignore-ledger.test.mjs`（钉住 `via='ignore'` 落库/过滤与 v160 重建保留数据、二次 apply 幂等）；新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）与 `specs/zhiku-review-publish-evidence/spec.md`；在 `product-blueprints/zhiku-knowledge.yaml` 为 `us-zk-review-publish` 登记 `links.changes: [zhiku-review-publish-evidence]` 并追加 history v5（version 4→5，故事正文与 status 保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-zhiku-knowledge-stories.mjs --all`，两条场景均 `pass`：A1（待审页入队且检索默认不命中 → `review/accept` 后 `trust=human-reviewed`、检索命中且进入 `min_trust=human-reviewed` feed 并离队；另一页 `review/ignore` 写 `via='ignore'` 台账后检索/feed 不出现、队列移除、页面保留且保持 `unverified`）与 A2（未 publish-public 时匿名读面 404 且不在公网列表；`POST publish-public` 后匿名读 200 且投影不含 `sources`/`audience`、内部页不变；`DELETE publish-public` 后立即 404、公网列表移除、内部页仍可读，再次 DELETE 返回 404）
- [x] 2.2 复跑 `node --test test/knowledge-review-ignore-ledger.test.mjs test/knowledge-authoring-ops.test.mjs`，8/8 全绿（含 `via='ignore'` 落库/过滤与 v160 重建幂等两条新增用例）
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs zhiku-review-publish-evidence`（2 条场景声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/zhiku-knowledge.yaml`（7 story(ies)，version 5，strict 通过）与 `openspec validate zhiku-review-publish-evidence --strict`（Change is valid）；注：`node scripts/check-product-blueprint.mjs changes --strict` 在本工作树有 13 处与本 change 无关的既有违反（facet-bench-observation-* / mobile-cloud-dev-agent-device-evidence / zhiyantai-internal 等），输出中无 zhiku 条目

## Workflow follow-up

- 已用 `openspec archive zhiku-review-publish-evidence --yes` 归档到 `openspec/changes/archive/2026-12-28-zhiku-review-publish-evidence/`，并把 `specs/zhiku-review-publish-evidence/spec.md` 合并进 `openspec/specs/zhiku-review-publish-evidence/spec.md`；故事 status 保持 draft，由 Tide gate/verdict 按证据判定是否 verified。
