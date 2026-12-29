---
stories:
  - us-wx-catalog-browse
---

# Change: wanxing-catalog-browse-evidence

## Why

`product-blueprints/wanxing.yaml` 的 `us-wx-catalog-browse`（目录里查得到服务，含定价与调用方式）已是 ready，但 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，两条验收场景 `acc-wx-1` / `acc-wx-2` 没有可复跑的 proven producer。

能力实现已经落在两个兄弟仓：

- `vaas-wanxing` MCP（`models_voices` 查可用语音模型）在 `fd-caas` 的 `mcp-server`（`mcp_server/main.py` 注册 `models_voices` 工具，`mcp_server/tools/generate.py: models_voices()` 读 `generators/voices_manifest.json` 并合 `lane_health`）：返回的 provider→models 列表逐条带模型标识 `public_model`、音色标识 `voices[].id` 与定价说明 `price_note`（即验收口径里的 model_id / voice_id / pricing 三字段）。
- 目录面 `wanxing.finddatatech.cloud` 的公开目录在 `fd-wanxing` 的 `wanxing-facade`（`services/wanxing-facade/a2a.js: createA2aFace`）与 `wanxing-web` 视图：
  - `GET /api/wanxing/v1/agents?facets=1` 返回 `facets.categories`（类别分面计数，chip 行数据源），`?category=<类别>` 在服务端先过滤后分页（facets 汇总保持未过滤全量）；每条服务带 `category`；
  - 每条服务可按 `slug` 精确展开读详情行（`?page_size=1&slug=`），`GET /api/wanxing/v1/a2a/<slug>/.well-known/agent-card.json` 给出可调用的 A2A 入口 `url`；目录页 `CatalogView.jsx` 把类别 chips 接到 `category` 查询参数、卡片链到 `#/agent/<slug>`，详情页 `AgentDetailView.jsx` 渲染「A2A 调用」curl 样例。

本 change 只补故事证据载体与真跑判据，不改已经生效的目录/MCP 行为，不改故事正文与 ready 状态（不把故事标成 verified）。不触碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件。

## What Changes

1. 新增 `scripts/wanxing-catalog-browse-probe.mjs`：
   - `acc-wx-1`：用兄弟仓 `fd-caas` `mcp-server` 的 fastmcp 真实客户端（in-memory MCP 协议）列工具并调用 `models_voices`，真读 `voices_manifest.json` + `lane_health`，断言返回语音模型列表逐条含模型标识（`public_model`）、音色标识（`voices[].id`）与定价（`price_note`）。
   - `acc-wx-2`：直接加载兄弟仓 `fd-wanxing` 的 `createA2aFace`（真实 Express 路由 + 真实 SQLite 账本，回环 127.0.0.1，不触网、不读本机凭据），渲染一份含 `模型` / `语音` / `生成` 三类服务的公开目录，真跑 facets 类别汇总、`?category=` 服务端过滤（逐类只返回该类、未知类别 0 条、facets 保持全量）、按 `slug` 展开详情行与 agent-card 调用入口 `url`；并核对 `CatalogView.jsx` 的类别 chips→`category` 查询参数/分类 badge/详情链接、`AgentDetailView.jsx` 的「A2A 调用」curl 样例与详情数据源。
2. 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-catalog-browse.acc-wx-1` / `acc-wx-2` 判据；定位兄弟仓 `fd-caas`（`FD_CAAS_ROOT` 可覆盖并扫描 `git worktree list`）与 `fd-wanxing`（`resolveFdWanxingRoot({ feature: "catalog-browse" })` 校验目录 facets/category 实现与两个视图文件），缺失或断言失败时具名报红（不 skip、不静态锚放绿）。
3. 新增 change 级 `acceptance.yaml`，以 2 条 dotted 场景声明覆盖 `us-wx-catalog-browse` 的两条 Given/When/Then。
4. 在 `product-blueprints/wanxing.yaml` 的 `us-wx-catalog-browse` 登记 `links.changes: [wanxing-catalog-browse-evidence]`，追加蓝图 history v35（version 34 → 35，updated 2026-12-29）；故事正文、`status: ready` 与验收场景不变（不标 verified）。

## Stories

- `us-wx-catalog-browse` — 目录里查得到服务，含定价与调用方式：调用方在萬星目录里列出可用服务，每条带 model_id / voice_id / pricing 与调用方式，选服务时当场知道能力、价格与怎么调。

## 判据口径

- `acc-wx-1`：Given「vaas-wanxing MCP」= 兄弟仓 `fd-caas` 的 `mcp-server` 真实 VAAS MCP 应用（工具清单含 `models_voices`）；When「调 models_voices」= fastmcp 真实客户端 `call_tool("models_voices", {})`；Then「返回模型列表含 model_id、voice_id、pricing 三字段」= 返回的每个模型行都有非空模型标识 `public_model` 与定价说明 `price_note`，至少一个模型带非空音色且音色有 `voices[].id`。
- `acc-wx-2`：Given「目录面 wanxing.finddatatech.cloud」= 兄弟仓 `fd-wanxing` 的 `createA2aFace` 公开目录路由（`/api/wanxing/v1/agents*` 与 agent-card）；When「打开目录浏览服务」= 带 `facets=1` 打开目录、按类别 chip 过滤、按 slug 展开某条；Then「服务按类别可筛（模型/语音/生成），每条可展开看调用方式」= facets.categories 汇总三类各 1、`?category=模型/语音/生成` 各只返回该类服务（未知类别 0 条）、按 slug 展开返回该详情行、agent-card 给该服务的 A2A 调用入口 `url`，且目录页/详情页视图源码把类别 chips 接到 `category` 查询参数并渲染「A2A 调用」样例。

## Non-goals

- 不在本仓重复实现 MCP 或目录逻辑，不改兄弟仓 `fd-caas` / `fd-wanxing` 的代码或测试；
- 不改 `product-blueprints/wanxing.yaml` 的故事正文、acceptance 文本与 ready 状态（不手改 verified）；
- 不触碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件；
- 不执行生产写入或读取本机生产凭据（探针不触网：fd-caas 侧 in-memory MCP + 本地 manifest，fd-wanxing 侧仅在 127.0.0.1 起真实 Express 实例与临时 SQLite 数据根）。

## Impact

- 文档：`product-blueprints/wanxing.yaml`（仅 links.changes + history v35）、`openspec/changes/wanxing-catalog-browse-evidence/*`。
- 测试：`scripts/wanxing-catalog-browse-probe.mjs`、`scripts/test-wanxing-runtime-stories.mjs`（依赖兄弟仓 `fd-caas` / `fd-wanxing` 检出与依赖，缺失时探针报红）。