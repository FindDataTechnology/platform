# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/education.yaml` 为 `us-edu-learner-mastery-state` 登记 `links.changes: [education-learner-mastery-evidence]` 并追加蓝图 history v6（故事正文/验收/`draft` 状态不变）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/education-learner-mastery-evidence/spec.md`，以可跑命令声明覆盖 `acc-edu-lm-1` / `acc-edu-lm-2`
- [x] 1.3 新增 `receipts/learner-mastery-2026-12-28.json` + `receipts/artifacts/{export.json,evidence.jsonl,synthetic.json,pytest.txt}`（产物 sha256 与回执互锁）
- [x] 1.4 新增 `scripts/test-education-learner-mastery-stories.mjs`：JS 独立复算证据 JSONL digest / Beta 掌握度重放 / 状态签名，校验工具面/图谱/本地与公网端到端/审计/导出重放/合成读数诚实边界 + 负例自证

## 2. 外部验证（2026-12-28，UTC+8）

- [x] 2.1 `fd-industry-data@d067ac4` 用 `git archive origin/main` 导出到隔离临时目录；关键文件 sha256 记入回执 `subject.file_hashes`（不改跨仓工作树）
- [x] 2.2 `python -m pytest tests/test_edu_learning_*.py -q` → `150 passed in 7.93s`
- [x] 2.3 起真实 `edu_learning_mcp.server`（FastMCP 4.2.4 HTTP `/mcp` + `/learn`，隔离 `EDU_LEARNING_DATA`）：学生 `/learn/api/{plan,attempt,turn}` 一轮（正确 0.666667 → 错因 `e.substitute_blind` 0.5 → 越界 `breached=true` → 合规 `breached=false` → 回合带 `correct=true`）后 master `0.6` / evidence_count 3；教师 MCP `tools/list` 8 工具（7+`learn_due`、无 `set_mastery`）、`learn_attempt` 再写一条（闭表外错因拒绝 `unknown_error_label`，`allowed_count=46`）、`learn_state` mastery 0.666667 / alpha 4 / beta 2 / evidence_count 4 / `lm-rules/v2`、`learn_export` 4 条证据、`learn_delete` 清空 4 行
- [x] 2.4 同一份导出证据重放：新目录新建证据库再导出 `export2 == export`、状态 sha256 相同；固定 `at`（+30 天）重放两次 / 逆序 / 另起 Python 进程同签名 `f14cbdef…21bb52`；无衰减 0.666667、固定 at 0.625；翻转首条证据 correct 状态签名变化
- [x] 2.5 合成学习者读数：旧 38 点图 `pp/v1 0.4683` vs `give_answer_always 0.4045`；当前 208 点图 `0.4694` vs `0.4055`；A/B/C 对照 `simulated=true` / `samples=256` / `verdict=descriptive_only` / `reason` 含「不构成效果宣称」；动作效果表假设值，诚实边界「真实数据标定前不外推」「不换算成学生成绩提升」
- [x] 2.6 公网 `https://qicai.finddatatech.cloud/learn` 2026-12-28 实测：页面 200（12670 bytes）、overview 208/46/`lm-rules/v2`/HttpOnly 匿名 cookie、plan `probe`、attempt 正确 0.6667 / 错因 0.5 / 未知错因 400、越界 breached=true / 合规 breached=false、回合后 mastery 0.6 / evidence_count 3
- [x] 2.7 越界审计证据：进程内 `Session.audit` total=2 / breaches=1（`Session.export()` 含 audit）；MCP 工具面无 audit 导出/落盘工具，限制写入回执 `limitations`

## 3. 已跑验证

- [x] 3.1 `node scripts/test-education-learner-mastery-stories.mjs --story us-edu-learner-mastery-state --scenario acc-edu-lm-1` — PASS
- [x] 3.2 `node scripts/test-education-learner-mastery-stories.mjs --story us-edu-learner-mastery-state --scenario acc-edu-lm-2` — PASS
- [x] 3.3 `node scripts/test-education-learner-mastery-stories.mjs --all` — PASS
- [x] 3.4 `node scripts/check-story-acceptance-decl.mjs education-learner-mastery-evidence` — 2 scenario declaration(s) valid
- [x] 3.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/education.yaml` — OK（17 story(ies), version 6, strict 通过）；全仓 `changes --strict` 仍 exit 1 是基线既有 10 条违反（facet-bench-observation-* / add-bench-observation / mobile-cloud-dev-agent-device-evidence / zhiyantai-internal 仓不可读），未涉及本 change
- [x] 3.6 `openspec validate education-learner-mastery-evidence --strict` — valid；`biome check scripts/test-education-learner-mastery-stories.mjs` — 0 errors；`git diff --check` — 无输出 exit 0
- [x] 3.7 2026-12-29 当前 main（4bd46500a9）复验：回执 `subject.file_hashes` 19 个文件 sha256 与 `git show d067ac4:<path>` 逐一相符、`docs/education/edu-learning.md` sha256 相符；在隔离目录 `/tmp/pkt040-src`（抽验与回执指纹一致）+ 新隔离 `EDU_LEARNING_DATA` 重起真实 `edu_learning_mcp.server` 与学生 `/learn` 面，复现 mastery 0.666667 / evidence_count 4 / `lm-rules/v2`、闭表外错因 400 `unknown_error_label`、越界 breached=true + audit 1/2、MCP 8 工具无 set_mastery、`learn_export` 4 条、`learn_delete` 4 行、重建导出 state sha `379e51733651…` 相同、固定 `at` 重放 0.625 / 无衰减 0.666667 / 跨进程同签名 `94e82fdd…`
- [x] 3.8 2026-12-29 公网只读探针：`GET https://qicai.finddatatech.cloud/learn` 200（12670 bytes，标题「启材 · 学习页」）；`GET /learn/api/overview` 200（21528 bytes，Set-Cookie `edu_learner=…; HttpOnly`）

## 4. 诚实边界 / 未做（不改故事状态）

- [x] 4.1 学生账号身份与教师名册：学生页当前是匿名 HttpOnly cookie（32 hex），Logto 账号登录 / RBAC 角色 / 教师按学生检索 `learner_id` 未实现（`docs/education/edu-learning.md`「未做」）；本轮未改 `fd-industry-data`（2026-12-29 pkt-004：边界登记为判据 `checkHonestBoundaries`——回执 limitations[0] 的匿名 HttpOnly cookie / `edu_learner` / Logto / RBAC / 名册口径与本地 32 位匿名 learner、公网 HttpOnly 漂移即报红；跨仓实现未做、不伪造）
- [x] 4.2 越界审计持久化：`Session.audit` 仅在进程内，MCP 工具面未导出/落盘，进程重启不保留；未在跨仓实现（2026-12-29 pkt-004：判据 `checkHonestBoundaries` 断言 `audit.audit_persisted_tool === false` 且 audit.note / limitations 写明进程内、无导出/落盘工具、重启不保留，改口径或声称已落盘即报红；跨仓持久化未做、不伪造）
- [x] 4.3 蓝图 Given 快照漂移：v5 写的 7 工具 / 38 点 / 14 错因 / 60 锚集仍是 legacy 子集，当前默认 8 工具 / 208 点 / 46 错因 / 256 锚；按约束未改验收正文，只在回执/提案记录（2026-12-29 pkt-004：`checkGraph` 锁定 legacy 38/14/60 与 current 208/46/256，`checkHonestBoundaries` 锁定 limitations 的双读数，删改任一读数即报红；蓝图正文未改）
- [x] 4.4 故事 `status` 保持 `draft`，不标 `verified`；是否归档与改状态留给流程/人类门（2026-12-29 pkt-004：`checkBlueprintStory` 断言 `status === "draft"` 且 `links.changes` 含本 change，负例自证改成 `verified` 即报红）

## Workflow follow-up

- 归档前若要把故事升为 verified，需人类确认上述 4.1/4.2 是否纳入验收或继续作为诚实边界；在此之前故事保持 `draft`，本 change 作为可复跑的 2026-12-28 证据载体留存。