# Delta for serious-text-authority-verify

## Purpose

锁定 `us-st-authority-verify` 故事的契约与场景证据口径：MCP 工具 `authority_verify`
从文本抽取《法规》第X条 / 指导案例N号 / 普通案号并逐条回表核验现行状态
（ok/warn/fail/unverified + provenance + summary）；本仓以可复跑探针真实加载兄弟仓
`fd-legal-search-mcp` 的 `tools_authority.py` 调用注册后的 `authority_verify`，
两条验收场景以离线假 `law_db.laws` / `law_db.guide_cases` 数据源判红判绿。

## ADDED Requirements

### Requirement: authority_verify 逐条核验现行状态并给出可核对出处
MCP 工具 `authority_verify`（兄弟仓 `fd-legal-search-mcp` 的 `fd_legal_search_mcp/tools_authority.py`）SHALL 从文本抽取《法规》第X条 / 指导案例N号 / 普通案号，逐条回表 `law_db.laws` 与 `law_db.guide_cases` 并返回 `verdict ∈ {ok, warn, fail, unverified}`；命中的条目 MUST 带 `provenance`（`source` / `stable_id` / `as_of`），已废止或不再参照的源 MUST 判 `fail`，现行有效但条号在正文定位不到的 MUST 判 `warn`。

#### Scenario: 有效法条 + 已废止/不再参照源 + 条号定位不到
- **GIVEN** 文本含《中华人民共和国民法典》第五百七十七条（现行有效）、第九百九十九条（正文无此条）、已废止的《旧条例》第一条与不再参照的指导案例5号
- **WHEN** 调用 `authority_verify`（经 `register()` 注册的真实工具函数，数据源为离线假 `law_db.laws` / `law_db.guide_cases`）
- **THEN** 民法典第五百七十七条判 `ok` 且 provenance 为 `{source: law_db.laws, stable_id: 69695, as_of: 2026-09-09}`；第九百九十九条判 `warn` 并在 note 指出条号未定位；《旧条例》第一条与指导案例5号判 `fail` 且各带 provenance 三件套；`summary = {total: 4, ok: 1, warn: 1, fail: 2, unverified: 0}`

### Requirement: 本库无可核源时如实 unverified 并给 summary 计数
`authority_verify` SHALL 对库中不存在的法规、无对应源的指导案例号与普通裁判文书案号判 `unverified` 并在 note 说明原因，MUST NOT 猜测状态或编造 provenance；响应 MUST 给出 `summary` 的 `total` / `ok` / `warn` / `fail` / `unverified` 计数。

#### Scenario: 未知法规 / 无源指导案例 / 普通案号
- **GIVEN** 文本含《不存在的法》第一条、指导案例99号与（2021）京01民终9号
- **WHEN** 调用 `authority_verify`
- **THEN** 三条均判 `unverified`、`found=false`、无 `provenance`，note 分别说明未在 `law_db.laws` 命中、未在 `law_db.guide_cases` 命中、普通裁判文书案号不在可核范围；`summary = {total: 3, ok: 0, warn: 0, fail: 0, unverified: 3}`

### Requirement: 故事场景判据以真实工具执行为证据
`scripts/test-serious-text-authority-verify.mjs` SHALL 通过 `scripts/authority-verify-probe.py` 加载兄弟仓 `fd-legal-search-mcp` 的真实 `tools_authority.py` 并调用注册后的 `authority_verify`；兄弟仓或运行依赖缺失时 MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-serious-text-authority-verify.mjs --story us-st-authority-verify --scenario acc-st-auth-1` 与 `--scenario acc-st-auth-2`
- **THEN** 两条命令均退出 0 并输出 `pass us-st-authority-verify.acc-st-auth-N`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出