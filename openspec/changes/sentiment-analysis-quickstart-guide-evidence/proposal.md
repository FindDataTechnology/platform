---
lane: fix
stories:
  - us-ss-quickstart-guide
---

# Change: sentiment-analysis-quickstart-guide-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-quickstart-guide`（首跑者 3 步拿到第一条可引用评分：新接入的分析师照 `domains.json` 的 quickstart 指引三步走——装上「情报舆情团队」pack、用 quickstart 语料提交一次、拿回带 `evidence_spans` 的评分并在智语页面看到它，当前 `status: draft`）在蓝图里没有 `links.changes`、没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描持续把它列为 story gap（acceptance 2 条：`acc-ss-quick-1`、`acc-ss-quick-2`）。

实现本体已在兄弟仓 `fd-sentiment` 落地：`fd_sentiment/quickstart.py` 的 `run_quickstart` 把三步串成可执行链路——第 1 步装上「情报舆情团队」pack 并做凭据/通道预检（缺凭据 `FD_SENTIMENT_LLM_API_KEY` 或通道未开 `FD_SENTIMENT_LLM_BASE_URL` / `FD_SENTIMENT_MODEL` / `FD_SENTIMENT_CHANNEL_ENABLED=false` 就在第一步停在 `stopped_at_step=1`、`error=quickstart_preflight_failed`，点名缺什么且不调模型不落库）；第 2 步用 `QUICKSTART_CORPUS` 三条评论提交一次 `score_batch`（真实 batch/scoring/storage 链路，逐字 `evidence_spans` 强制校验）；第 3 步按 `doc_id` 回查第一条带 `evidence_spans` 的评分，并经 `/review?doc_id=<doc_id>` 页面渲染该条（`review_page.render_doc_detail`）。但本仓 `web/public/domains.json` 与 `facet/web/public/domains.json` 的 `serious-social` 条目里没有可机读的 `quickstart_guide`（三步/语料/预检项/回查页模板），首跑者无指引可循。

本 change 补齐本仓侧的指引声明与收口证据载体：在两份 `domains.json` 的 `serious-social` 条目新增 `quickstart_guide`（3 步 + 三条 quickstart 语料与 `fd-sentiment` `QUICKSTART_CORPUS` 同源 + 凭据/通道预检项 + `/review?doc_id={doc_id}` 模板），新增真跑探针 `scripts/sentiment-quickstart-probe.py` 并在 `scripts/test-sentiment-analysis-stories.mjs` 注册两条场景检查，新增 `acceptance.yaml` 声明 2 条 `command-succeeds` 场景、规格增量与提案/任务记录，并在 `product-blueprints/sentiment-analysis.yaml` 为故事登记 `links.changes: [sentiment-analysis-quickstart-guide-evidence]`（version 18→19）；不重复实现 quickstart 本体、不改动兄弟仓、不把故事 `status` 手改成 verified。「情报舆情团队」是 fleet 团队模板而非市场在架 pack，按 2026-12-29 平台修正 `serious-social.backing` 保持 `kind: none`（不被本改动回改），探针改以仓内 `docs/fleet-templates/staging/teams/intel-sentiment.json` 核对 pack 名称与 `packId`。

## Stories

- `us-ss-quickstart-guide` — 首跑者 3 步拿到第一条可引用评分（r-analyst、r-agent）。

## What Changes

1. `web/public/domains.json` / `facet/web/public/domains.json`：`serious-social` 条目新增 `quickstart_guide`（`pack: 情报舆情团队`、3 步 `steps`、`corpus` 三条评论、`preflight.credentials/channel` 环境变量清单、`review_url_template: /review?doc_id={doc_id}`、`command: python -m fd_sentiment.quickstart`），两份副本保持逐字节一致；不改 `backing`。
2. 新增 `scripts/sentiment-quickstart-probe.py`：读本仓两份 `domains.json` 的 `quickstart_guide` 并校验与兄弟仓 `fd-sentiment` 的 `QUICKSTART_CORPUS` 同源，结合团队模板核对「情报舆情团队」`packId`；真跑 `run_quickstart`（临时 SQLite、不触网、FakeLLM 仅替换模型客户端）；第 2 步经真实 `score_batch` 落库并直连 SQLite 核对 `scores` 原始行 `evidence_json`；第 3 步经真实 ASGI 应用（Starlette TestClient）验证 `/review?doc_id=...` 200 渲染与未知 `doc_id` 404 明示缺失；预检失败场景断言停在第一步、点名缺少项、零模型调用、零落库。
3. 修改 `scripts/test-sentiment-analysis-stories.mjs`：新增 `quickstartProbe(scenario)` 调用封装并注册 `us-ss-quickstart-guide.acc-ss-quick-1` / `acc-ss-quick-2` 两条场景检查（含两份 domains.json 指引形状/一致性/预检项锚点校验与团队模板名称校验）。
4. 新增 `openspec/changes/sentiment-analysis-quickstart-guide-evidence/acceptance.yaml`：2 条 `command-succeeds` 场景声明，`target` 指向 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-quickstart-guide --scenario <id>`，`expect: "pass"`。
5. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 `us-ss-quickstart-guide` 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
6. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-quickstart-guide` 登记 `links.changes: [sentiment-analysis-quickstart-guide-evidence]`，version 18→19 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
7. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的实现任务与可执行验证判据。

## 判据口径

- `acc-ss-quick-1`（全新环境，按 domains.json quickstart 指引走完三步 → 拿到至少一条带 `evidence_spans` 的评分；页面能按 `doc_id` 回查该条）：探针校验两份 `domains.json` 的 `serious-social.quickstart_guide` 一致且 3 步/语料/pack/预检项/`review_url_template` 齐全，团队模板 `docs/fleet-templates/staging/teams/intel-sentiment.json` 名为「情报舆情团队」且带 `packId`；用 `FakeLLM`（按 `doc_id` 返回语料逐字引文与正确 `char_start/char_end`）与 `install_pack` 回调跑 `run_quickstart`：断言 `ok=true`、`installed=["情报舆情团队"]`、`steps` 为 1/2/3、第 2 步出分 3 条、第 3 步首个 `doc_id=qs-comment-1`；三条评分均带逐字 `evidence_spans` 且 `scores` 原始行 `evidence_json` 可核对、`batch_id=quickstart`；模型调用 3 次；真实 ASGI `GET /review?doc_id=qs-comment-1` 返回 200 且渲染 `data-testid="doc-summary"`/`data-doc-id="qs-comment-1"`/`data-testid="evidence-span"` 与全部引文，未知 `doc_id` 返回 404 且含 `data-testid="doc-missing"`。
- `acc-ss-quick-2`（缺凭据或通道未开，执行 quickstart → 在第一步就明确报缺什么，而不是三步走完才失败）：探针构造四类第一步受阻输入——缺凭据（`api_key=""`）、通道未开（`base_url=""`/`model=""`）、通道显式禁用（`channel_enabled=False`）、未装 pack（`pack_installed=False`）——断言 `ok=false`、`stopped_at_step=1`、`error=quickstart_preflight_failed`、`steps` 仅一步、`message` 点名缺失项（`FD_SENTIMENT_LLM_API_KEY` / `FD_SENTIMENT_LLM_BASE_URL` / `FD_SENTIMENT_MODEL` / `FD_SENTIMENT_CHANNEL_ENABLED` / `情报舆情团队`）、`missing` 带对应 `kind`/`env`；全程 `NeverLLM` 零调用、`store.list_scores` 为空且 `scores` 原始表 0 行、pack 安装回调未被调用；缺省环境 `preflight()` 同样在 step 1 同时点名「缺凭据」与「通道未开」及对应环境变量。

## 非目标

- 不在本包内重写兄弟仓 `fd-sentiment` 的 quickstart 实现（`fd_sentiment/quickstart.py`）或 `/review?doc_id=` 页面；探针只按 domains.json 指引真跑并核验其行为。
- 不改 `market-annotations.json` / `market-catalog.json`（本故事不涉及新工具注解）。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的故事正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；仅登记 `links.changes` 与 version/history。
- 不改两份 `domains.json` 的 `serious-social.backing`（`kind: none`、`packs: []`，由平台 05b4c6a945 与市场在架 pack 同步）。

## Impact

- 脚本：`scripts/sentiment-quickstart-probe.py`（新增）、`scripts/test-sentiment-analysis-stories.mjs`（新增 `quickstartProbe` 与两条场景映射）。
- 领域数据：`web/public/domains.json`、`facet/web/public/domains.json`（`serious-social.quickstart_guide` 同步新增）。
- 文档/规格：`openspec/changes/sentiment-analysis-quickstart-guide-evidence/*`、`product-blueprints/sentiment-analysis.yaml`（links + version 19 / history）。
- 不改 `server.js` / `dsh-profile.js` 等热点文件，避免与当前 main 冲突。