---
lane: fix
stories:
  - us-ss-language-coverage
---

# Change: sentiment-analysis-language-coverage-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-language-coverage`（中英混排文本的评分口径有明示：评分结果标注所用口径对语言的覆盖（中文/英文/混排），混排低质时明示，跨语言批量不把「口径不覆盖」当成「中性情绪」，当前 `status: draft`）在蓝图里没有 `links.changes`、没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描仍把它列为 story gap（acceptance 2 条：`acc-ss-lang-1`、`acc-ss-lang-2`）。

语言覆盖的实现本体已在兄弟仓 `fd-sentiment` 落地：`fd_sentiment/language.py` 判定文本语言与覆盖状态（`language` / `language_coverage` / `language_detail` 含 `zh_ratio` 与 `mixed_quality`）；`current_prompt_version` 返回口径覆盖声明（`by_language.zh=covered`、`by_language.en=not_covered`、`supported_range`、`unsupported_range`、`mixed_zh_min_ratio`）；`score_batch` 逐条标注语言判定与覆盖状态，不覆盖的条目以 `status=not_covered`、`score=null` 明示（不是 0 分）且不调用模型、不落库，混排低质明示 `mixed_quality=low`，全英文批次被批次级明示拒绝（`rejected=true`、`error=language_not_covered`、`reason` 含「支持范围」）；`score_document` 对不覆盖语言同样显式拒绝并给出 `supported_range`。本仓侧的真跑探针 `scripts/sentiment-language-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的 `us-ss-language-coverage` 场景映射已由上一轮工作包（pkt-031）落地基线，本包复核其真实通过。

本 change 补齐本仓侧的收口证据载体与双侧登记：新增 `acceptance.yaml` 声明 2 条 `command-succeeds` 场景、规格增量与提案/任务记录，并在 `product-blueprints/sentiment-analysis.yaml` 为故事登记 `links.changes: [sentiment-analysis-language-coverage-evidence]`（version 15→16）；不重复实现语言覆盖能力、不改动兄弟仓、不把故事 `status` 手改成 verified。

## Stories

- `us-ss-language-coverage` — 中英混排文本的评分口径有明示（r-analyst / r-eval）。

## What Changes

1. 新增 `openspec/changes/sentiment-analysis-language-coverage-evidence/acceptance.yaml`：2 条 `command-succeeds` 场景声明，`target` 指向 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-language-coverage --scenario <id>`，`expect: "pass"`。
2. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 `us-ss-language-coverage` 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
3. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-language-coverage` 登记 `links.changes: [sentiment-analysis-language-coverage-evidence]`，version 15→16 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
4. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。
5. 复核既有探针 `scripts/sentiment-language-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的两条场景映射在真实 `fd-sentiment` MCP 工具面 + 临时 SQLite 上通过（探针与场景映射已在基线，不重复新增）。

## 判据口径

- `acc-ss-lang-1`（一批中英混排评论 → 完成评分 → 每条标注语言判定与覆盖状态；不覆盖的条目给出明确标记而非 0 分）：探针用 4 条评论（`zh-1` 纯中文、`mix-ok` 中文主导混排、`mix-low` 英文主导混排低质、`en-1` 全英文）调 `score_batch`：断言 `rejected=false`、`total=4`、`ok=2`、`not_covered=2`、`failed=0`、`skipped=0`，返回含 `prompt_version`/`mixed_zh_min_ratio`/`supported_range` 的 `language_coverage` 声明；`results` 逐条带 `language`/`language_coverage`/`language_detail`；`zh-1`=`ok/zh/covered` 出分并落库、`mix-ok`=`ok/mixed/partial`（`mixed_quality=ok`、`zh_ratio >= mixed_zh_min_ratio`）出分并落库；`mix-low`（`language=mixed`、`mixed_quality=low`、`zh_ratio < mixed_zh_min_ratio`）与 `en-1`（`language=en`）为 `status=not_covered`、`language_coverage=not_covered`、`score=null`（不是 0 分）、`record=null`、`error` 含 `not_covered` 与 zh 支持范围；模型只调用覆盖的 `zh-1`/`mix-ok`，不覆盖两条不落库；`score_document` 对混排低质单篇返回 `error=language_not_covered`、`language=mixed`、`language_coverage=not_covered`、`mixed_quality=low`、`score=null`、含 zh 的 `supported_range` 且不调模型。
- `acc-ss-lang-2`（全英文批次 → 完成评分 → 口径覆盖声明与实际一致，不覆盖则批次级明示拒绝并说明支持范围）：探针先调 `current_prompt_version` 读 `language_coverage` 声明（`prompt_version` 一致、`by_language.zh=covered`、`by_language.en=not_covered`、`supported_range` 含 zh、`unsupported_range` 含 en，零模型调用）；再以 2 条全英文（`en-1`、`en-2`）调 `score_batch`：断言返回的 `language_coverage` 与声明一致；声明 `en=not_covered` 时 `rejected=true`、`error=language_not_covered`、`total=2`、`ok=0`、`not_covered=2`、`failed=0`、`skipped=0`、`supported_range` 与声明一致、`reason` 含「支持范围」与 zh；逐条 `language=en`、`language_coverage=not_covered`、`status=not_covered`、`score=null`、`error` 含 `not_covered` 与 zh；模型零调用、`list_scores` 零落库。

## 非目标

- 不在本包内重写兄弟仓 `fd-sentiment` 的语言覆盖实现或 MCP 工具（探针只真跑并核验其行为）。
- 不在本包改动 `market-annotations.json`（`language_coverage` / `mixed_quality` / `score=null (never 0)` / `language_not_covered` / `supported_range` / `all-English batch` 声明已在基线，场景检查会逐项校验）。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；仅登记 `links.changes` 与 version/history。

## Impact

- 文档/规格：`openspec/changes/sentiment-analysis-language-coverage-evidence/*`、`product-blueprints/sentiment-analysis.yaml`（links + version 16 / history）、`openspec/specs/sentiment-analysis-evidence/spec.md`（归档时合并增量）。
- 不改 `server.js` 等热点文件；不改探针与测试脚本（基线已有且复核通过）。