# sentiment-analysis-evidence Specification

## ADDED Requirements

### Requirement: 首跑者三步 quickstart 以 domains.json 指引与真实三步输出为证据源
sentiment-analysis 蓝图的 `us-ss-quickstart-guide` SHALL 以 `scripts/sentiment-quickstart-probe.py`（经 `test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的 `run_quickstart` 为证据（临时 SQLite、不触网、FakeLLM 仅替换模型客户端）。两份 `domains.json` 的 `serious-social.quickstart_guide` MUST 一致且含三步、与 `QUICKSTART_CORPUS` 同源的语料、凭据/通道预检项；pack 名 MUST 与 `docs/fleet-templates/staging/teams/intel-sentiment.json` 团队模板一致，`review_url_template` MUST 为 `/review?doc_id={doc_id}`；不要求回改已同步在架 pack 的 `serious-social.backing`。

#### Scenario: 全新环境按 domains.json 三步指引走完拿到带 evidence_spans 的评分且页面按 doc_id 回查
- **GIVEN** 全新临时 SQLite 环境与 FakeLLM 替身（按 `doc_id` 返回语料逐字引文与正确 `char_start`/`char_end`），两份 `domains.json` 的 `serious-social.quickstart_guide` 与 `fd-sentiment` 语料同源
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-quickstart-guide --scenario acc-ss-quick-1`
- **THEN** 退出 0 并输出 `pass us-ss-quickstart-guide.acc-ss-quick-1`：第 1 步装上「情报舆情团队」pack 且凭据/通道预检通过；第 2 步 `score_batch` 三条 quickstart 语料全部出分且每条记录带非空逐字 `evidence_spans`（`quote` 等于原文 `char_start:char_end` 切片、`batch_id=quickstart`），直连 SQLite 核对 `scores` 原始行 `evidence_json` 与记录一致、共 3 条，模型调用 3 次；第 3 步回查 `doc_id=qs-comment-1`，真实 ASGI 应用 `GET /review?doc_id=qs-comment-1` 返回 200 并渲染 `data-testid="doc-summary"`、`data-doc-id="qs-comment-1"`、`data-testid="evidence-span"` 与逐字引文，未知 `doc_id` 返回 404 且含 `data-testid="doc-missing"`

### Requirement: 缺凭据或通道未开在第一步明确报缺且不调模型不落分数
sentiment-analysis 蓝图的 `us-ss-quickstart-guide` SHALL 以真实 `run_quickstart` / `preflight` 输出证明第一步预检：缺凭据、通道未开、通道禁用或未装「情报舆情团队」pack 时 MUST 停在 `stopped_at_step=1`、`error=quickstart_preflight_failed`，在 `message`/`missing` 点名缺什么，且 MUST NOT 进入第二步、调用模型或落评分记录。

#### Scenario: 缺凭据或通道未开或未装 pack 都在第一步报缺且零模型调用零落库
- **GIVEN** 四类第一步受阻输入（缺凭据 `api_key=""`；通道未开 `base_url=""`/`model=""`；通道显式禁用 `channel_enabled=false`；未装 pack `pack_installed=false`）以及清空凭据/通道环境变量后的缺省环境
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-quickstart-guide --scenario acc-ss-quick-2`
- **THEN** 退出 0 并输出 `pass us-ss-quickstart-guide.acc-ss-quick-2`：四类受阻输入均返回 `ok=false`、`stopped_at_step=1`、`error=quickstart_preflight_failed`、`steps` 长度 1；`message` 分别点名 `FD_SENTIMENT_LLM_API_KEY`（缺凭据）、`FD_SENTIMENT_LLM_BASE_URL` 与 `FD_SENTIMENT_MODEL`（通道未开）、`FD_SENTIMENT_CHANNEL_ENABLED`（显式禁用）、`情报舆情团队`（未装 pack），`missing` 带对应 `kind`/`env`；`NeverLLM` 零调用、`list_scores` 为空且 `scores` 原始表 0 行、pack 安装回调未被调用；缺省环境 `preflight()` 同样在 `step=1` 同时点名「缺凭据」与「通道未开」及对应环境变量，且预检项与 `domains.json` 声明的凭据/通道环境变量清单一致

### Requirement: us-ss-quickstart-guide 场景声明与蓝图双侧登记
`sentiment-analysis-quickstart-guide-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-quickstart-guide` 的 2 条 dotted 场景并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`；两份 `domains.json` 的 `serious-social.quickstart_guide` MUST 含 3 步、语料、预检项与回查页模板。

#### Scenario: us-ss-quickstart-guide 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-quickstart-guide-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-quickstart-guide.acc-ss-quick-1`、`us-ss-quickstart-guide.acc-ss-quick-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-quickstart-guide` 的 `links.changes` 含 `sentiment-analysis-quickstart-guide-evidence`，且 `status` 仍为 draft