# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `web/public/domains.json` 与 `facet/web/public/domains.json` 的 `serious-social` 条目新增 `quickstart_guide`：3 步（装「情报舆情团队」pack + 凭据/通道预检 → 用 quickstart 语料提交一次 `score_batch` → 按 `doc_id` 回查带 `evidence_spans` 的评分并在 `/review?doc_id=<doc_id>` 页面看到它）、三条 quickstart 语料（与兄弟仓 `fd-sentiment` 的 `QUICKSTART_CORPUS` 同源）、凭据/通道预检项与回查页模板，两份副本保持一致
- [x] 1.2 新增 `scripts/sentiment-quickstart-probe.py`：读两份 domains.json quickstart 指引并校验同源；以 `docs/fleet-templates/staging/teams/intel-sentiment.json` 核对「情报舆情团队」pack 名称与 `packId`（不要求已被平台同步为 `none` 的 `serious-social.backing`）；真跑兄弟仓 fd-sentiment 的 `run_quickstart`（临时 SQLite、不触网、FakeLLM 仅替换模型客户端），直连 SQLite 核对 `scores` 原始行 `evidence_json`，经真实 ASGI 应用验证 `/review?doc_id=` 页面按 doc_id 回查与未知 doc_id 404 明示缺失
- [x] 1.3 修改 `scripts/test-sentiment-analysis-stories.mjs`：新增 `quickstartProbe()` 并注册 `us-ss-quickstart-guide.acc-ss-quick-1` / `acc-ss-quick-2` 场景检查（含两份 domains.json 指引形状、一致性、预检项与团队模板锚点校验）
- [x] 1.4 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-quickstart-guide.acc-ss-quick-1` 与 `us-ss-quickstart-guide.acc-ss-quick-2`
- [x] 1.5 新增 `specs/sentiment-analysis-evidence/spec.md` 规格增量（两条场景的真跑判据 + 双侧登记）
- [x] 1.6 `product-blueprints/sentiment-analysis.yaml` 为 `us-ss-quickstart-guide` 登记 `links.changes: [sentiment-analysis-quickstart-guide-evidence]`，version 18→19 并追加 history（`status: draft` 保持不变）
- [x] 1.7 新增 `tasks.yaml` 记录本 change 的 implement/verify 判据

## 2. 验证

- [x] 2.1 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-quickstart-guide --scenario acc-ss-quick-1` → `pass us-ss-quickstart-guide.acc-ss-quick-1`（exit 0）
- [x] 2.2 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-quickstart-guide --scenario acc-ss-quick-2` → `pass us-ss-quickstart-guide.acc-ss-quick-2`（exit 0）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-quickstart-guide-evidence` → 2 scenario declaration(s) valid
- [x] 2.4 `node scripts/check-product-blueprint.mjs --strict product-blueprints/sentiment-analysis.yaml` → OK（16 story(ies), version 19）
- [x] 2.5 `openspec validate sentiment-analysis-quickstart-guide-evidence --strict` 通过；`git diff --check` 通过

## Workflow follow-up

- 归档到 `openspec/changes/archive/2026-12-29-sentiment-analysis-quickstart-guide-evidence/` 时把 `specs/sentiment-analysis-evidence/spec.md` 的增量合并进 `openspec/specs/sentiment-analysis-evidence/spec.md`；故事保持 `draft`，由 Tide gate/verdict 按场景证据判定状态，实时缺口扫描不再把 `us-ss-quickstart-guide` 当无载体故事。