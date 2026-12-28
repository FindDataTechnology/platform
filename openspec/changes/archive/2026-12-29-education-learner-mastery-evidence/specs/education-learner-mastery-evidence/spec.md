# education-learner-mastery-evidence Specification

## Purpose

education 蓝图 `us-edu-learner-mastery-state`（draft）的验收证据契约：以 2026-12-28 实测回执与在册产物（`openspec/changes/archive/2026-12-29-education-learner-mastery-evidence/receipts/learner-mastery-2026-12-28.json` 与 `receipts/artifacts/`）为证据对象，由 `scripts/test-education-learner-mastery-stories.mjs` 独立复算证据 JSONL digest、Beta 掌握度重放与状态签名，锁定 8 工具面（蓝图 7 工具 + `learn_due`、无 `set_mastery`）、图谱 legacy/current 双读数、闭表错因与越界披露审计、重放确定性、合成读数诚实边界及四条未做边界；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: education 的 us-edu-learner-mastery-state 以带日期的真实回执为证据源，判据独立可复算

education 蓝图的 `us-edu-learner-mastery-state` SHALL 以 `openspec/changes/archive/2026-12-29-education-learner-mastery-evidence/receipts/learner-mastery-2026-12-28.json` 与 `receipts/artifacts/` 的在册产物为证据对象；判据 MUST 可执行，且在工具面/图谱/证据 digest/重放签名/合成读数诚实边界/四条未做边界（匿名身份与教师名册 / 进程内审计 / Given 快照漂移 / 故事 draft）缺失或漂移时 MUST 具名报红。判据 MUST NOT 依赖外部仓或 Python，证据 JSONL digest、Beta 掌握度重放与状态签名 MUST 在 JS 里独立复算。故事 MUST 保持 `draft`（本 change 不把故事标 verified）。

#### Scenario: acc-edu-lm-1 学生作答一轮后教师可读证据推导掌握度、闭表错因、下一步动作与越界审计

- **WHEN** 运行 `node scripts/test-education-learner-mastery-stories.mjs --story us-edu-learner-mastery-state --scenario acc-edu-lm-1`
- **THEN** 退出 0：回执 schema/日期/被测提交（`fd-industry-data@d067ac4`）与关键文件 sha256 齐备，产物指纹一致；工具面为 8 个（蓝图 Given 的 7 工具 `learn_graph/learn_plan/learn_turn/learn_state/learn_attempt/learn_export/learn_delete` 全在 + `learn_due`），无 `set_mastery`/直接写掌握度入口；legacy 图谱 38 点/14 错因/60 人工锚与蓝图 Given 相符，current 208 点/46 错因/256 锚（60 人工+196 LLM 候选）登记漂移；本地真实 MCP 服务 + `/learn` 端到端一轮后 `learn_state` 返回 mastery `0.666667`（alpha 4 / beta 2 / evidence_count 4 / attempts 4 / correct 3 / `lm-rules/v2` / 半衰期 30 天 / sources 4），闭表错因 `e.substitute_blind` 持久化且 `e.made_up` 被拒 `unknown_error_label`（allowed 46），动作在 5 动作闭集（`pp/v1`），越界披露 `breached=true` 带 fingerprint 且 `Session.audit` 记 2 次裁决/1 次越界；公网 `https://qicai.finddatatech.cloud/learn` 2026-12-28 实测同轮 mastery `0.6` / evidence_count 3 / HttpOnly 匿名 cookie；缺工具 / 出现 `set_mastery` / 越界不判 / 越界不审计 / 闭表外错因被接受 / 图谱数不符 / 非 HttpOnly / 闭集外动作负例均被拒绝

#### Scenario: acc-edu-lm-2 同一份导出证据重放必得同一掌握度状态且合成读数诚实边界成立

- **WHEN** 运行 `node scripts/test-education-learner-mastery-stories.mjs --story us-edu-learner-mastery-state --scenario acc-edu-lm-2`
- **THEN** 退出 0：`evidence.jsonl` 4 条（追加式 JSONL）逐行 digest 与 JS 复算一致且含闭表错因元数据；`export.json` 与回执 state 一致（mastery 0.666667 / alpha 4 / beta 2 / evidence_count 4），新证据库重建导出逐字段相等且 export/fresh 状态 sha256 相同；固定 `at=最后证据+30天` 重放两次、逆序与另起进程重放均得同一签名（mastery 衰减到 0.625），无衰减 mastery 0.666667，翻转首条 attempt 的 correct 必得不同签名；合成学习者旧图 `pp/v1 0.4683` vs `give_answer_always 0.4045`、当前默认图 `0.4694` vs `0.4055`，A/B/C 对照 `samples=256`、`simulated=true`、`simulated_bias_note` 含「偏差未排除」、`verdict=descriptive_only`、`reason` 含「不构成效果宣称」；动作效果表为假设值且 `honesty.statement` 含「不换算成学生成绩提升」与「真实数据标定前不外推」；`learn_delete` 删空 4 行后导出 evidence 0 / state `{}`；读数篡改 / 诚实边界删除 / simulated=false / 重放签名漂移 / 翻转不改状态 / delete 残留 / 跨进程不一致负例均被拒绝

#### Scenario: 蓝图双侧登记且不把故事标 verified

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs education-learner-mastery-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/education.yaml`
- **THEN** acceptance 声明 2 条 dotted 场景 valid；`product-blueprints/education.yaml` 的 `us-edu-learner-mastery-state.links.changes` 含 `education-learner-mastery-evidence`，故事 `status` 仍为 `draft`，验收正文未改

#### Scenario: 四条诚实边界可复核（匿名身份与教师名册 / 进程内审计 / Given 漂移 / 故事 draft）

- **WHEN** 运行 `node scripts/test-education-learner-mastery-stories.mjs --story us-edu-learner-mastery-state --scenario acc-edu-lm-1`（`acc-edu-lm-2` 同样执行本组判据）
- **THEN** 退出 0：回执 `limitations` 恰为 4 条并逐条登记未做边界——①学生身份是匿名 HttpOnly cookie `edu_learner`（32 位 hex / 本地 learner 为 32 位匿名 hex），Logto 账号登录 / RBAC 角色 / 教师按 `learner_id` 名册尚未实现（`docs/education/edu-learning.md`「未做」）；②越界审计只在进程内 `Session.audit`，回执 `acc_edu_lm_1.audit.audit_persisted_tool === false` 且 note 与 limitations 写明 MCP 工具面无导出/落盘工具、进程重启不保留；③蓝图 v5 Given 的 7 工具 / 38 知识点 / 14 错因 / 60 锚集是 legacy 子集，当前默认 8 工具 / 208 点 / 46 错因 / 256 锚（60 人工 + 196 LLM 候选），漂移登记在 limitations 且未改蓝图正文；④本 change 只在平台仓登记证据与判据，不改 `fd-industry-data` 实现，不把故事 `status` 改成 `verified`（保持 `draft`）；删任一 limitation、把 `audit_persisted_tool` 改成 true、把匿名 cookie 改成非匿名、删漂移读数、把故事 `status` 改成 `verified` 的负例均被拒绝