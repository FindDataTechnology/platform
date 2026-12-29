# Tasks: wanxing-catalog-browse-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 新增 `scripts/wanxing-catalog-browse-probe.mjs`：两条场景各自真跑兄弟仓实现，不触网、不读本机凭据——`acc-wx-1` 用 `fd-caas` `mcp-server` 的 fastmcp 真实客户端（in-memory MCP）列工具并调 `models_voices`，真读 `generators/voices_manifest.json` + `lane_health`，断言返回语音模型列表逐条含模型标识（`public_model`）、音色标识（`voices[].id`）与定价（`price_note`），样例 `model_id=tencent-tts voice_id=101001 pricing=腾讯云精品音色 后付费 ¥0.3/万字符（通用档）`；`acc-wx-2` 加载 `fd-wanxing` `services/wanxing-facade/a2a.js: createA2aFace`（真实 Express 路由 + 真实 SQLite 账本，127.0.0.1），渲染 `模型` / `语音` / `生成` 三类服务的公开目录，真跑 `GET /api/wanxing/v1/agents?facets=1`（facets.categories 三类各 1）→ `?category=模型|语音|生成` 服务端过滤逐类只返回该类且 facets 保持全量 3 类、未知类别 0 条 → 每条按 `slug` 展开详情行（`?page_size=1&slug=`）+ `GET /api/wanxing/v1/a2a/<slug>/.well-known/agent-card.json` 给出 A2A 调用入口 `url`；并核对 `CatalogView.jsx`（`facets?.categories` chips→`category` 查询参数、`category-badge-`、`#/agent/`）与 `AgentDetailView.jsx`（`A2A 调用` curl 样例、`page_size=1&slug=`、`agent-card.json`）视图表面
- [x] 1.2 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-catalog-browse.acc-wx-1` / `acc-wx-2` 判据与 `runCatalogBrowseScenario`；`resolveFdWanxingRoot` 新增 `feature: "catalog-browse"` 校验（`createA2aFace` + `facets` + `q.category` + 两个视图文件在检出中，不满足时退回临时检出钉住提交 `d88d9f9` 复用 `node_modules`）；新增 `resolveFdCaasRoot`（`FD_CAAS_ROOT` 可覆盖并扫描 `git worktree list`，要求 `mcp-server/mcp_server/tools/generate.py` 与 `generators/voices_manifest.json` 在位）；缺失或断言失败具名报红（不 skip、不静态锚）
- [x] 1.3 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`specs/wanxing-catalog-browse-evidence/spec.md` 规格增量，以及 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.4 在 `product-blueprints/wanxing.yaml` 为 `us-wx-catalog-browse` 登记 `links.changes: [wanxing-catalog-browse-evidence]` 并追加 history v35（version 34 → 35，updated 2026-12-29；故事正文、acceptance 与 status 保持 ready，不手改 verified）；不触碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件

## 2. 验证

- [x] 2.1 运行 `node scripts/check-story-acceptance-decl.mjs wanxing-catalog-browse-evidence` → `wanxing-catalog-browse-evidence: 2 scenario declaration(s) valid`（exit 0）
- [x] 2.2 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-catalog-browse --scenario acc-wx-1` → `pass us-wx-catalog-browse.acc-wx-1`（exit 0；真跑 fd-caas vaas MCP：fastmcp 客户端列工具 30 个含 models_voices，调用返回 2 providers / 2 models / 4 voices，逐条含 model_id(public_model)/voice_id(voices[].id)/pricing(price_note)）
- [x] 2.3 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-catalog-browse --scenario acc-wx-2` → `pass us-wx-catalog-browse.acc-wx-2`（exit 0；真跑 fd-wanxing 公开目录：facets 三类（模型/语音/生成 各 1）→ `?category=` 逐类过滤只返回该类、未知类别 0 条且 facets 保持全量 3 类；每条按 slug 展开详情行 + agent-card 调用入口；CatalogView 类别 chips→category 参数、AgentDetailView 渲染 A2A 调用 curl 样例）
- [x] 2.4 运行 `node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml` → `product-blueprints/wanxing.yaml: OK — 62 story(ies), version 35`，✔ strict 通过（exit 0）
- [x] 2.5 运行 `openspec validate wanxing-catalog-browse-evidence --strict` → `Change 'wanxing-catalog-browse-evidence' is valid`（exit 0）
- [x] 2.6 运行 `node --test lib/story-evidence-decl.test.js lib/story-acceptance-audit.test.js` → tests 13 / pass 13 / fail 0（exit 0）
- [x] 2.7 运行 `node_modules/.bin/biome check scripts/wanxing-catalog-browse-probe.mjs scripts/test-wanxing-runtime-stories.mjs` 与 `git diff --check` → 均 exit 0

## 3. 诚实边界 / 未做

- [x] 3.1 不改兄弟仓 `fd-caas` / `fd-wanxing` 的代码或测试；探针真跑依赖其检出与依赖已安装（`FD_CAAS_ROOT` / `FD_WANXING_ROOT` 可覆盖），找不到实现/依赖时具名报红而非 skip
- [x] 3.2 不改 `product-blueprints/wanxing.yaml` 的故事正文、验收文本与 `status: ready`（不手改 verified，由 Tide 证据链判定）
- [x] 3.3 不执行生产写入或读取本机生产凭据；acc-wx-1 只在本地跑 fd-caas 的 `models_voices`（本地 manifest + lane_health，不触网），acc-wx-2 只在 127.0.0.1 起真实 facade 实例与临时 SQLite 数据根，不触网
- [x] 3.4 验收场景字面类别「模型/语音/生成」按策展标签注入公开目录（生产线上 2026-12-29 实测 facets 类别为 guide/company/consulting/research/legal/planning/wire）；`wanxing-web/src/labels.js` 的 `CATEGORY_LABELS` 未收录「模型/语音/生成」，未知类别 chip 文案回退「其他」（接口按 category 原值过滤不受影响）——如实记为风险，不臆造新类别词表

## Workflow follow-up

- 归档时用 `openspec archive wanxing-catalog-browse-evidence --yes` 把 change 移入
  `openspec/changes/archive/2026-12-29-wanxing-catalog-browse-evidence/`，并将
  `specs/wanxing-catalog-browse-evidence/spec.md` 合并进
  `openspec/specs/wanxing-catalog-browse-evidence/spec.md`；故事 status 保持 ready，
  由 Tide gate/证据链判定 verified。