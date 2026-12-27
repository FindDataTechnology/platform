# Delta for law-workbench-citation-verify

## Purpose

锁定 `us-lw-citation-verify`（审查结论逐条附引证核验与风险提示）三条可执行证据判据：工作台 `POST /api/workspace/citations/verify` 与 `fd-legal-search-mcp` 的 `authority_verify` 逐条给出闭集 verdict 与可核对 provenance、库中无源判 unverified 不猜测（acc-lw-cite-1）；审查运行摘要与 Markdown/Word/交付包导出含「风险提示（引证核验）」计数与 fail/warn 条目（acc-lw-cite-2）；两条场景判据由 `scripts/test-law-workbench-citation-verify.mjs` 真实加载兄弟仓 `law-bench-internal` 与 `fd-legal-search-mcp` 实现执行，兄弟仓或依赖缺失时具名报红。

## ADDED Requirements

### Requirement: 引证逐条给出闭集 verdict 与可核对 provenance，库中无源判 unverified 不猜测
工作台 `POST /api/workspace/citations/verify`（兄弟仓 `law-bench-internal` 的 `src/web/routes/workspace.py` → `src/workspace/authority.py`）SHALL 从文本抽取《法规》第X条 / 裁判文书案号，逐条返回 `verdict ∈ {ok, warn, fail, unverified}`、`as_of` 与顶层 `source`；库中无对应源 MUST 判 `unverified`、`found=false` 并说明未命中，MUST NOT 猜测状态或编造 `law_id`。`fd-legal-search-mcp` 的 `authority_verify` SHALL 同时抽取指导案例N号，命中条目 MUST 带 `provenance`（`source` / `stable_id` / `as_of`），已废止 / 不再参照判 `fail`、条号在正文定位不到判 `warn`、无对应源判 `unverified` 且不带 provenance。

#### Scenario: 行政处罚法第X条 + 指导案例N号逐条核验
- **GIVEN** 文本含《中华人民共和国行政处罚法》第六十三条（现行有效且条号在正文）、第九百九十九条（条号定位不到）、已废止的《旧条例》第一条、《不存在的法》第一条、不再参照的指导案例5号（`fd-legal-search-mcp` 路径）/ 不再参照的（2020）最高法民申1号、（2021）京01民终9号与指导案例99号（无源）
- **WHEN** 调用工作台 `POST /api/workspace/citations/verify` 路由处理器（法规库为离线假连接）与 `fd-legal-search-mcp` 经 `register()` 注册的 `authority_verify`
- **THEN** 工作台路径 summary = `{total: 6, ok: 1, warn: 1, fail: 2, unverified: 2}`，每条带 verdict 闭集与 `as_of`，无源条目 `unverified/found=false` 且说明未命中；`authority_verify` summary = `{total: 7, ok: 1, warn: 1, fail: 2, unverified: 3}`，命中条目 provenance 三件套齐全（行政处罚法 `law_db.laws/501/2026-12-25`、旧条例 `law_db.laws/502/2026-12-25`、指导案例5号 `law_db.guide_cases/1002/2011-03-20`），无源条目不编造 provenance

### Requirement: 审查运行摘要与导出报告含「风险提示（引证核验）」计数与 fail/warn 条目
`review_table` 或 `batch_review` 运行结果 SHALL 带 `citation_summary` 的 `total/ok/warn/fail/unverified` 计数；`summarize` / `render_markdown`（审查报告.md）SHALL 输出「## 风险提示（引证核验）」段落并列出 fail/warn 条目与 unverified 提示；`build_report_docx`（审查报告.docx）与交付包 manifest SHALL 保持同一口径的计数与风险提示。

#### Scenario: 已有 review_table / batch_review 运行的事项查看结果并导出报告
- **GIVEN** 一个事项已有 `review_table` 与 `batch_review` 运行，引证核验结果为 ok 1 / warn 2 / fail 2 / unverified 2
- **WHEN** 查看运行结果（`result.citation_summary`）并生成 Markdown 报告、Word 报告与交付包 zip
- **THEN** 两次运行的 `citation_summary` 均为 `{total: 7, ok: 1, warn: 2, fail: 2, unverified: 2}`；Markdown/Word 摘要含「风险提示（引证核验）」段落，列出 ok/warn/fail/unverified 计数与 fail 条目（《旧条例》第一条、（2020）最高法民申1号）、warn 条目（《中华人民共和国行政处罚法》第九百九十九条、《修订法》第一条）及「另有 2 条未能核验」提示；交付包 manifest.summary 与之一致

### Requirement: 故事场景判据以真实实现执行为证据
`scripts/test-law-workbench-citation-verify.mjs` SHALL 通过 `scripts/law-workbench-citation-probe.py` 真实加载兄弟仓 `law-bench-internal` 与 `fd-legal-search-mcp` 的实现并执行两条场景；兄弟仓或运行依赖缺失时 MUST 带具名 fail 非零退出，不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-law-workbench-citation-verify.mjs --story us-lw-citation-verify --scenario acc-lw-cite-1` 与 `--scenario acc-lw-cite-2`
- **THEN** 两条命令均退出 0 并输出 `pass us-lw-citation-verify.acc-lw-cite-N`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出