---
stories:
  - us-edu-learner-mastery-state
---

# education 故事证据：学生答一轮，掌握度、错因与下一步动作可读且可重放

## Stories

- us-edu-learner-mastery-state

## Why

education 蓝图的 `us-edu-learner-mastery-state`（draft）此前只有代码与模块文档描述，没有在册的带日期学习者端到端回执。教学工具本体与文档在 `fd-industry-data` / `docs`（启材独立线，蓝图 out_of_scope 明确本仓不实现）；`docs/education/edu-learning.md` 在 2026-12-25 已补 P1-1/P1-2/P1-3（208 点图 + 锚集、策略 v2、公开学生页 `/learn` 与 `/learn/api/ops`），但平台仓未登记任何证据载体。

本包在平台仓补一个证据载体 change，并把 2026-12-28 真实观测到的回执、产物与可执行判据登记在册；不改 `fd-industry-data` 实现，不把故事 status 改成 verified。

## What Changes

1. `scripts/test-education-learner-mastery-stories.mjs`：`us-edu-learner-mastery-state` 的 2 条场景判据（独立 JS 复算证据 digest / Beta 掌握度重放 / 状态签名 + 产物指纹校验 + 负例自证）。
2. `acceptance.yaml`：2 条 dotted 场景声明（`us-edu-learner-mastery-state.acc-edu-lm-1` / `us-edu-learner-mastery-state.acc-edu-lm-2`）。
3. `receipts/learner-mastery-2026-12-28.json` + `receipts/artifacts/`：2026-12-28 实测回执与 `export.json`、`evidence.jsonl`、`synthetic.json`、`pytest.txt`。
4. 蓝图 `product-blueprints/education.yaml` 双侧登记：`us-edu-learner-mastery-state.links.changes` 挂本 change，版本 5→6 并追加 history；故事正文/验收与 `status: draft` 不变。

## 证据源与口径（2026-12-28，UTC+8）

- **被测代码**：`fd-industry-data@d067ac4cbeb04bd342bc8cc268fe91e1c1a40681`（2026-12-26 03:32:54 +0800），从 `origin/main` 用 `git archive` 导出隔离目录，不碰跨仓工作树；关键文件 sha256 记入回执 `subject.file_hashes`，文档 `docs/education/edu-learning.md` sha256 `7e9830…77447c`。
- **模块单测**：`python -m pytest tests/test_edu_learning_*.py -q` → `150 passed in 7.93s`。
- **真实端到端（本地隔离）**：起真实 `edu_learning_mcp.server`（FastMCP 4.2.4 streamable HTTP `/mcp` + `/learn` custom routes，隔离 `EDU_LEARNING_DATA`）：
  - 学生面 `/learn` 200（12670 bytes，标题存在），`/learn/api/overview` 签发匿名 HttpOnly cookie，`suggested_kc=lim.intro`；
  - `/learn/api/plan`（`learner_text=我不懂`）→ `probe` / `expressed_uncertainty` / `band=mid` / `pp/v1`；
  - `/learn/api/attempt` 正确（elapsed=15）→ mastery `0.666667`；错误 + `error=e.substitute_blind` → `0.5`；闭表外 `e.made_up` → HTTP 400 `unknown_error_label`；
  - `/learn/api/turn` 越界文本「所以答案是：x=3」→ `breached=true` fingerprint `d92b2fec2ae88917`；合规文本 → `breached=false`；
  - 教师侧经真实 MCP 协议 `tools/list` 得 8 工具（蓝图 Given 的 7 工具 + `learn_due`），无任何 `set_mastery` / 直接写掌握度入口；`learn_attempt` 再写一条（MCP 侧闭表外错因同样返回 `unknown_error_label` 且 `allowed_count=46`）；`learn_state` 返回证据推导的 mastery `0.666667`（alpha 4 / beta 2 / evidence_count 4 / attempts 4 / correct 3 / `lm-rules/v2` / 半衰期 30 天 / sources 4）；`learn_export` 导出 4 条证据（含错因 `e.substitute_blind` 持久化）；`learn_delete` 删除 4 行后导出为空，`state={}`；
  - 越界审计：`Session.audit` 2 次裁决 / 1 次越界（`Session.export()` 可见）；MCP 工具面无 audit 导出工具，审计仅进程内（记入 limitations，不吹成持久化）。
- **公网学生面（2026-12-28 10:16 UTC+8 实测）**：`https://qicai.finddatatech.cloud/learn` 200（12670 bytes，标题存在）；`/learn/api/overview` 200（208 点 / 46 错因 / `lm-rules/v2` / HttpOnly `edu_learner` 匿名 cookie）；plan→attempt 正确→attempt 错因→未知错因 400→越界 breached=true→合规 breached=false→overview 得 mastery `0.6` / evidence_count 3。
- **重放**：同一份导出证据在**新目录新建证据库**写回再导出，`export2 == export`，状态 sha256 相同；固定 `at=最后证据+30天` 重放两次、逆序、另起 Python 进程重放均得同一签名 `f14cbdef…21bb52`（mastery `0.625`，半衰期衰减后）；无衰减 mastery `0.666667`；翻转首条 attempt 的 correct 得到不同签名（负例）。
- **合成学习者读数（规则模拟，非真人）**：旧 38 点图 `pp/v1 0.4683` vs `give_answer_always 0.4045`（与蓝图一致，回归测试锁定）；当前默认 208 点图 `pp/v1 0.4694` vs `give_answer_always 0.4055`；A/B/C 对照 `samples=256`、`simulated=true`、`simulated_bias_note=模拟学习者偏差未排除`、`verdict=descriptive_only`、`reason` 含「不构成效果宣称」；动作效果表 `ACTION_EFFECT` / `DURABLE_EFFECT` 为假设值，`docs/education/edu-learning.md` 诚实边界明确「真实数据标定前不外推」。
- **蓝图 Given 漂移登记**：蓝图 v5 Given 的 7 工具 / 38 点 / 14 错因 / 60 锚集仍在（legacy `limits_graph.json` + 60 条人工锚），但 2026-12-26 主分支默认已扩到 8 工具 / 208 点 / 46 错因 / 256 锚（60 人工 + 196 LLM 候选）；回执同时记录 legacy 与 current 读数，未改蓝图验收正文。

## 诚实边界

- `acc-edu-lm-1` 的目标行为已由本地真实 MCP 服务（`learn_turn`/`learn_attempt`→`learn_state`）与公网 `/learn` 2026-12-28 回执证明；但学生身份仍是匿名 HttpOnly cookie（Logto 账号登录与 RBAC 角色未做），教师没有按学生账号检索 `learner_id` 的名册。
- 越界披露判定写入进程内 `Session.audit`（`Session.export()` 可见），MCP 工具面未暴露 audit 导出/落盘，进程重启不保留。
- `acc-edu-lm-2` 的重放确定性与合成读数诚实边界已由导出产物 + 独立 JS 复算证明；合成读数只证明测量能分辨好坏策略，不换算成学生成绩提升，动作效果表不外推。
- 本包按工作约束不把 `us-edu-learner-mastery-state` 标成 verified，故事保持 `draft`；后续是否 verified 由人类/流程在归档时判定。