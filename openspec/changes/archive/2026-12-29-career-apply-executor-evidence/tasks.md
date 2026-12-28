# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/career.yaml` 为 `us-a-apply-executor` 登记 `links.changes: [career-apply-executor-evidence]`（故事正文、2 条验收场景与 `status: draft` 不变），并在 history 数组末尾追加 `version: 20 / date: '2026-12-29'` 的登记条目（本条基于工作树基线 version 18，未改 version 行与 history 顶部：最新 main 已由并行包抬到 v20/并在顶部追加条目，把本 change 的登记放到末尾可避免落地合并冲突；见 §2.6 `git merge-file` 验证）
- [x] 1.2 新增 `.openspec.yaml`、`acceptance.yaml` 与 `specs/career-apply-executor-evidence/spec.md`，以可跑命令声明覆盖 `acc-a-apply-1` / `acc-a-apply-2`（目标 `node scripts/test-career-stories.mjs --story us-a-apply-executor --scenario <id>`）
- [x] 1.3 新增 `scripts/probe-recruitment-apply-executor.py`：真跑兄弟仓 `fd-recruitment-mcp`（`intents.create/confirm/claim_next/start/finish`、`confirmation.issue_token/verify_token`、`server.verify_device_token`、`_append_result_event`、`_result_state`）与 `fd-recruitment-bridge`（`runtime.validate_intent/execute_intent/run`、`confirmation.verify_token`），临时 SQLite `FD_RECRUITMENT_DB` + 本地 fixture + 注入 transport，不发外网请求、不写兄弟仓
- [x] 1.4 新增 `receipts/apply-executor-2026-12-29.json`：2026-12-29 06:02:28 +08:00 从本机兄弟仓检出真跑采集（`fd-recruitment-mcp@3686a6b8d6e669806bd3f86e213078865bb3a563` 5 个关键文件 sha256；`fd-recruitment-bridge@3549a9c824bd7cb2efb007c56164df5751cfbe98` 8 个关键文件 sha256），含 `acc_a_apply_1` / `acc_a_apply_2` 与 3 条 `honest_boundaries`
- [x] 1.5 在 `scripts/test-career-stories.mjs` 新增 `us-a-apply-executor` 两条场景判据（helper 块插在基线 `assertErrorReceipt` 之后、CHECKS 条目插在 `us-h-org-choose-channels` 之前，避开最新 main 在 585 行与文件末尾的新增块）：定位兄弟仓（`FD_RECRUITMENT_MCP_ROOT` / `FD_RECRUITMENT_BRIDGE_ROOT` 可覆盖，默认 `~/finddata/...`）、跑其 pytest 场景用例 + Python 真跑探针 + 校验带日期回执口径

## 2. 已跑验证

- [x] 2.1 `node scripts/test-career-stories.mjs --story us-a-apply-executor --scenario acc-a-apply-1` — `pass`（exit 0）：pytest mcp `31 passed in 0.42s`、bridge `54 passed, 53 subtests passed in 0.07s`；probe `device_bound=True token_reuse=confirmation_reused inbound_bind=0 inbound_listen=0 leak=False result_keys=7 outcome=submitted cloud_state=succeeded`；回执 `2026-12-29` / `mcp@3686a6b` / `bridge@3549a9c`
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-a-apply-executor --scenario acc-a-apply-2` — `pass`（exit 0）：pytest mcp `26 passed in 0.85s`、bridge `20 passed, 2 subtests passed in 0.04s`；probe `unconfirmed_claim=empty missing_token=confirmation_invalid expired=confirmation_expired reuse=confirmation_reused unknown=unknown/ACTION_UNCONFIRMED apply_calls=1 recreate=duplicate_intent`
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs career-apply-executor-evidence` — `2 scenario declaration(s) valid`（exit 0）
- [x] 2.4 `/opt/homebrew/bin/openspec validate career-apply-executor-evidence --strict` — `Change 'career-apply-executor-evidence' is valid`（exit 0）
- [x] 2.5 `node --check scripts/test-career-stories.mjs`、`/opt/homebrew/bin/python3 -m py_compile scripts/probe-recruitment-apply-executor.py`、`git diff --check` — 均 exit 0 无输出
- [x] 2.6 避免与最新 main 冲突的合并预演：
  - `git show HEAD:<file>`（a4e0d22bb3 基线）为 base、本工作树为 ours、`git show origin/main:<file>`（2b2ef0526a，career v20）为 theirs 跑 `git merge-file --diff3 -p` → `product-blueprints/career.yaml` exit 0 / 0 conflicts；`scripts/test-career-stories.mjs` exit 0 / 0 conflicts
  - 未触碰上次落地 main 触雷的三个文件 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js`
- [x] 2.7 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` — 蓝图结构 `OK — 23 story(ies), version 18`，仅 1 条 `STRICT_WARN_VERSION_NOT_BUMPED`（内容变化但 version 未递增 18→18）：系本分支刻意不动 version 行以免与并行包的 v18→v20 抬升合并冲突；集成后文件随最新 main 处于 v20 且已提交（committed == working）时该告警不触发
- [x] 2.8 `node scripts/check-product-blueprint.mjs changes --strict` — 本 change 未新增关系违反（输出中的 `add-bench-observation` / `mobile-cloud-dev-agent-device-evidence` 等为基线既有跨仓/归档债务）；仅上述 `VERSION_NOT_BUMPED` 告警仍出现
- [x] 2.9 `2026-12-29 pkt-001` 边界判据复跑：`node scripts/test-career-stories.mjs --story us-a-apply-executor --scenario acc-a-apply-1` 与 `--scenario acc-a-apply-2` 均 `pass`（exit 0，pytest mcp `31 passed`/`26 passed`、bridge `54 passed, 53 subtests passed`/`20 passed, 2 subtests passed`；回执重采集 `captured_at=2026-12-29T06:25:00+08:00`，5 条诚实边界判据锁定 + 8 条负例自证）；`/opt/homebrew/bin/python3 -m py_compile scripts/probe-recruitment-apply-executor.py`、`node --check scripts/test-career-stories.mjs`、`git diff --check` 均 exit 0

## 3. 诚实边界 / 未做（不改故事状态）

- [x] 3.1 蓝图场景写「执行器领取并执行；Then 校验 device_id 与一次性令牌」：`fd-recruitment-bridge` 与 `fd-recruitment-mcp` 的 `confirmation.verify_token` 均实现签名/过期/jti 一次性校验（回执实测 `confirmation_expired` / `confirmation_reused` / `confirmation_invalid`）；但 bridge `runtime.validate_intent` 目前只校验 `device_id`、`confirmation_token` 存在与 `payload_hash` 一致，尚未在 `execute_intent` 中接线 `verify_token`（设计 D5 遗留）；回执 `executor_runtime_calls_verify_token=false` 如实登记，不写成已闭环（2026-12-29 pkt-001：边界登记为判据 `executorBoundaryError`/`checkExecutorHonestBoundaries`——回执该字段必须 `false` 且与兄弟仓 `runtime.py` 源码实读一致，出现 `verify_token` 或两端 `confirmation.py` 缺 `def verify_token(` 即报红并提示重采集回执；`acc-a-apply-2` 仍真跑两端过期/复用/篡改拒绝；跨仓 `execute_intent` 接线未做、不伪造）
- [x] 3.2 蓝图场景写「拒绝并回报缺失项」：实现为七键结果信封的 `error_code=confirmation_invalid`（缺 `confirmation_token` / `payload_hash` 不符）、`device_mismatch`、`forbidden_intake_field`，没有独立 `missing[]` 字段；回执以 `missing_field=confirmation_token` 登记缺项口径（2026-12-29 pkt-001：判据锁定回执 `execute_missing_token` 的 `outcome=failed` / `error_code=confirmation_invalid` / `missing_field=confirmation_token` / `key_count=7` / `runner_calls=0`，禁止出现独立 `missing`/`missing_fields` 字段，且 `honest_boundaries` 必须含「没有独立 missing[] 字段」；改口径即报红）
- [x] 3.3 `intents.create` 回包 `payload_hash`（带空格 JSON）与 `claim`/确认令牌 `payload_hash`（紧凑 JSON 规范化）序列化口径不同，确认页与执行器各自闭环；本 change 不改兄弟仓实现（2026-12-29 pkt-001：探针真跑 create→confirm→claim 并把 `payload_hash_serialization` 五项（create 带空格 JSON / claim 紧凑 JSON / 两值不同 / 确认用 create 值 / 令牌绑定 claim 值）写入重采集回执，判据逐项锁定 `true` 且 `honest_boundaries` 含该口径；兄弟仓实现未改）
- [x] 3.4 `fd-recruitment-mcp` 工作树含 harness 生成的未跟踪 `.facet*` 文件，回执 `worktree_clean=false` 如实记录；关键文件 sha256 与回执一致（2026-12-29 pkt-001：判据实跑兄弟仓 `git rev-parse HEAD`、13 个关键文件 sha256、`git status --porcelain` 与回执逐项核对——HEAD==回执提交、指纹==回执、dirty==!worktree_clean，且 `fd-recruitment-mcp` 未跟踪条目仅 `.facet*`（`.facet-acp-sessions.json` / `.facet-chat-session.json` / `.facet/`）；出现其他改动或指纹漂移即报红）
- [x] 3.5 故事 `status` 保持 `draft`，不改 `product-blueprints/*.yaml` 的验收正文、不把故事手改成 verified；是否升 verified / 归档留给 Tide gate 与 story verdict（2026-12-29 pkt-001：判据解析 `product-blueprints/career.yaml` 断言 `us-a-apply-executor.status === "draft"`、`links.changes` 含 `career-apply-executor-evidence`、两条验收场景 `given/when/then` 与冻结文本逐字一致；负例把 status 改成 verified 或改验收正文即报红；本包未改蓝图）

## Workflow follow-up

- 集成落地 `career-apply-executor-evidence` 后按流程把 `specs/career-apply-executor-evidence/spec.md` 合并进 `openspec/specs/`。
- 兄弟仓 `fd-recruitment-mcp` / `fd-recruitment-bridge` 行为或 fixture 变化时，重跑 `scripts/probe-recruitment-apply-executor.py --capture-receipt` 重新采集带日期回执并更新判据。
- 若要让执行器端也在 `execute_intent` 接线 `verify_token`（闭合 D5 遗留），需在 `fd-recruitment-bridge` 仓单独提 change，本包不越界修改。
- 本 change 的蓝图 `history` 条目挂在 v20 下（version 行由并行落地的最新 main 承接），集成后若后续再抬版本无需迁移该条目。