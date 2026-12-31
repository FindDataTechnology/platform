# AI 执行计划（Execution Plan）

> 目标：让 AI 从「拆卡片清单」升级为「给出可调度的执行方案」：怎么实现、拆几张卡、如何聚类、派给什么岗位与权限、预算多少、怎么验收、何时合并。AI 保留主动性，Harness 负责硬约束与可追溯。

## 1. 为什么需要执行计划

此前的 Tide 迭代方式有两个痛点：

- **AI 只被当成分卡器**：任务拆完后仍按静态流程逐卡跑，「多少个 card 一起实行、什么时候做、交给谁」没有成为 AI 的决策对象。
- **每张卡一个新 ACP 会话**：小目标被切碎后浪费 token，且上下文无法复用。

`execution-plan/1` 把「实现方案 + 调度意图」变成一份可校验、可保存、可物化到 Tide 的结构化计划：

- 默认小目标 `single_session`（一张卡 + 可选自动收口），避免无意义多会话；
- 只有确实可并行的独立切片才用 `multi_session`，同波次共享文件的卡会被直接拒绝；
- 岗位权限有硬上限（最小权限），验证/评审不能改代码、实现者不能删数据；
- 自动合并必须等全部实现卡完成，验收判据不可省略；
- 计划可反复读取、校验、物化、查状态，并可经 HTTP 只读暴露。

## 2. 数据契约

### 2.1 `execution-plan/1`

```json
{
  "schema": "execution-plan/1",
  "planId": "smoke-plan-plan",
  "goalId": "smoke-plan",
  "title": "Plan smoke",
  "objective": "为 execution-plan 模块补一个纯函数导出 planSchemaVersion() 返回当前 schema 常量，并补一条单元测试",
  "acceptance": ["node --test test/execution-plan.test.mjs 通过"],
  "executionMode": "single_session",
  "roles": [
    {
      "id": "implementer",
      "kind": "implementer",
      "pack": null,
      "agent": null,
      "harness": null,
      "capabilities": ["edit-code", "run-tests"],
      "permissions": [
        { "resource": "repo:lib/execution-plan.js", "actions": ["read", "update"] },
        { "resource": "repo:test/execution-plan.test.mjs", "actions": ["read", "update"] }
      ],
      "budget": { "maxRounds": 3, "maxTokens": null }
    },
    {
      "id": "steward",
      "kind": "steward",
      "capabilities": ["verify-tests", "merge"],
      "permissions": [
        { "resource": "repo:lib/execution-plan.js", "actions": ["read", "call"] },
        { "resource": "repo:test/execution-plan.test.mjs", "actions": ["read", "call"] }
      ],
      "budget": { "maxRounds": 2, "maxTokens": null }
    }
  ],
  "cards": [
    {
      "id": "c1",
      "title": "导出 planSchemaVersion 并补单测",
      "kind": "implement",
      "role": "implementer",
      "cluster": "cluster-1",
      "approach": "在 lib/execution-plan.js 基于 EXECUTION_PLAN_SCHEMA 导出 planSchemaVersion()；在 test/execution-plan.test.mjs 新增断言并运行测试",
      "files": ["lib/execution-plan.js", "test/execution-plan.test.mjs"],
      "acceptance": [{ "kind": "command-succeeds", "target": "node --test test/execution-plan.test.mjs" }],
      "needs": [],
      "priority": 1,
      "budget": { "maxRounds": 3 }
    }
  ],
  "merge": {
    "mode": "auto",
    "role": "steward",
    "after": ["c1"],
    "acceptance": [{ "kind": "command-succeeds", "target": "node --test test/execution-plan.test.mjs" }]
  },
  "clusters": [{ "id": "cluster-1", "cards": ["c1"], "files": ["lib/execution-plan.js", "test/execution-plan.test.mjs"] }],
  "budget": { "maxSessions": 2, "maxRounds": 6 },
  "replan": { "mode": "human_approved", "triggers": ["ci_red_twice", "scope_change"] },
  "notes": [],
  "schedule": {
    "waves": [{ "index": 1, "cards": ["c1"] }],
    "merge": { "wave": 2, "after": ["c1"] }
  }
}
```

### 2.2 硬约束（`lib/execution-plan.js`）

| 约束 | 规则 / 错误码 |
| --- | --- |
| 会话模式 | `single_session` 只允许 1 卡；多卡必须 `multi_session` → `SINGLE_SESSION_MULTI_CARD` |
| 实现卡三件套 | `approach`、`files`、可执行 `acceptance` 缺一不可 → `CARD_APPROACH_REQUIRED` / `CARD_FILES_REQUIRED` / `ACCEPTANCE_REQUIRED` |
| 依赖图 | `needs` 必须存在且无环 → `CARD_NEED_UNKNOWN` / `CARD_NEEDS_CYCLE` |
| 同波写冲突 | 无依赖关系的同波卡若共享文件 → `PARALLEL_FILE_OVERLAP`（用 `needs` 串行即可） |
| 岗位种类 | `implementer / reviewer / verifier / steward / operator` |
| 最小权限 | 复用 `lib/rbac-decision.js` 的 `ACTIONS/validatePolicy`；禁 `resource:"*"`；implementer 可 `read/create/update/call`；reviewer/verifier/operator 仅 `read/call`；`delete` 只有 steward → `ROLE_PERMISSION_TOO_BROAD` / `ROLE_PERMISSION_UNSAFE` |
| 自动合并 | `merge.mode=auto` 必须有存在的 role、非空可执行 acceptance、`after` 覆盖全部 implement 卡 → `MERGE_ROLE_UNKNOWN` / `MERGE_MISSING_IMPLEMENT` |

自动聚类：未写 `cluster` 的卡由 `autoClusterCards` 按「共享文件或依赖相连」用并查集归为 `cluster-1/2/...`，并输出 `clusters` 摘要。

### 2.3 状态推导

`derivePlanState(plan, observations)` 接受 Tide 台账状态映射（`queued/offered → queued`、`claimed/leased/running → running`、`done/ready/failed/blocked/cancelled` 等），输出卡状态、`ready/running/blocked`、merge 状态与 `nextAction`（`run | wait | merge | done | blocked | idle`）。

## 3. AI 规划器（`lib/execution-plan-planner.js`）

- 输入：goal（支持 `goal-loop/1` 风格：`contract.title/objective/definitionOfDone.criteria` 等）、`repoFacts`（git head/branch/最近提交 + goal 文件/约束）、`roleCatalog`、`previousErrors`。
- prompt 明确 schema、硬约束、最少会话原则、可执行 acceptance 类型（`command-succeeds / file-contains / output-contains / artifact-exists / exit-code / llm-judged`）与 JSON 模板。
- `extractPlannerJson` 容错 Markdown fence、前后解释文字、字符串内花括号（平衡括号提取第一个合法 JSON 对象）。
- `planExecutionWithAI`：
  - runner 可为函数或 `{run, runTask}`；
  - 进程/网络失败直接 `PLANNER_RUNNER_FAILED`；
  - 规划非法或校验失败追加 `previousErrors` 重试，默认 `maxAttempts=1`（上限 5）；
  - 校验前用 goal 补齐缺失的 `goalId/title/objective/acceptance/planId`，不篡改验收标准。

## 4. 本地计划库（`lib/execution-plan-store.js`）

- 目录：`FACET_EXECUTION_PLANS_DIR` 或 `~/.facet/execution-plans`；
- 文件：`<planId>.json`，record schema `execution-plan-record/1`：`{ schema, plan, applied, createdAt, updatedAt }`；
- 原子写入 + `0600` 权限；`saveExecutionPlan` 保留已有 `applied` 状态；坏文件在 `list` 时跳过、`show` 明确报 `PLAN_RECORD_CORRUPT`。

## 5. 物化到 Tide（`server/execution-plan-tide.js`）

`materializeExecutionPlan(plan, { repo, baseSha, branch, waveId?, fleetId?, capacity?, runCwd?, deadlineSeconds?, now? })`：

1. 先用 `validateExecutionPlan` 校验（fail-closed）；
2. 校验 `/api/execution-plans/:planId` 所读的同一 record；
3. 若给定 `waveId` 已存在 → `WAVE_EXISTS`；
4. 先预检查全部 `bl-<planId>--<cardId>` 不存在（避免半建 wave），再 `createWave({capacity: clamp(1..18), customId, fleetId})` 并 `setWaveClusters`；
5. 卡片通过 `buildTideTaskCard` 构建，`card.source.tide` 写入 `planId/planCardId/planGoalId/planRole/capabilities/permissions/pack/agent/harness/kind/needs`；Tide 角色映射：`tide-implementer / tide-reviewer / tide-verifier / tide-steward / tide-operator`，AI 岗位 id 保留在 `planRole`；
6. `merge.mode=auto` 额外生成 `bl-<planId>--merge`：ledger `kind:"review"`、role `tide-steward`、`source.tide.merge=true`、needs=after 卡、白名单=前置卡文件并集；
7. 返回 `applied`：`{ waveId, taskIds, taskIdByCard, mergeTaskId, repo, baseSha, branch, fleetId, appliedAt }`。

## 6. CLI 与只读 API

```bash
# 1) 让 AI 产出执行计划（默认 harness doubao；dsh 直连平台网关当前不可用）
facet plan propose --file goal.json --repo . --harness doubao --attempts 1

# 只查看会发给 AI 的 prompt / 不保存
facet plan propose --file goal.json --repo . --dry-run --no-save

# 2) 查看与校验本地计划
facet plan list
facet plan show --id smoke-plan-plan
facet plan validate --file plan.json

# 3) 物化到 Tide 台账（显式 --db 用于独立/临时 sqlite；缺省沿用 Tide 配置）
facet plan apply --id smoke-plan-plan --repo . --base <baseSha> --branch <branch> --db /tmp/tide.db --fleet plan-smoke --capacity 1

# 3b) 一步到位：propose（强制保存，可 --out 导出）→ 对生成的 planId 执行 apply
facet plan run --file goal.json --repo . --harness doubao --out plan.json --base <baseSha> --branch <branch> --db /tmp/tide.db --capacity 1

# 只看 run 会发给 AI 的 prompt（--dry-run 不保存计划、不触发 apply）
facet plan run --file goal.json --repo . --dry-run

# 4) 读取计划相对 Tide 台账的进度
facet plan status --id smoke-plan-plan --db /tmp/tide.db
```

| 命令 | 行为 |
| --- | --- |
| `propose` | 读 goal JSON，收集 repoFacts（git HEAD/branch/最近 3 条 commit + goal files/constraints），调用 `facet chat --harness <name> --json`（超时默认 240s），校验、保存、可选 `--out` 导出；`--dry-run` 只输出 prompt；`--no-save` 不落库 |
| `list / show / validate` | 纯本地，不触碰 Tide 数据库 |
| `apply` | 解析 repo/base=`git HEAD`/branch=当前分支（或 `plan/<id>`）→ 物化 → 更新 record.applied；已 applied 且无 `--force` 返回 `PLAN_ALREADY_APPLIED`（exit 1） |
| `run` | = propose（强制保存，`--no-save` 以 USAGE exit 2 拒绝；`--dry-run` 只输出 prompt 不触发 apply；可用 `--out` 导出计划 JSON）+ apply（同 `apply` 的 `--repo/--base/--branch/--wave/--fleet/--db/--capacity/--force` 参数与错误码）；apply 侧 `--capacity` 非法时在调用规划器前即以 USAGE exit 2 拒绝（不落计划、不建台账）；输出 `{ ok, planId, applied, summary, saved, ledgerBackend, updatedAt, … }`；propose 失败（exit 1）原样返回错误且不物化 |
| `status` | 读取 applied wave 的 `task_ledger`，映射观察值后输出 `state`（`nextAction`、ready/running/blocked、merge）；台账读取失败写入 `ledgerNote` 不崩溃 |

HTTP（与 goal routes 同鉴权）：

- `GET /api/execution-plans` → `{ schema: "execution-plan-api/1", plans: [...] }`
- `GET /api/execution-plans/:planId` → `{ schema, plan, applied, ... }`
- 匿名 401、非法 planId 400、未知 plan 404、坏记录 500；不接受 query 指定任意目录。

## 7. 测试与真实冒烟

```bash
node --test \
  test/execution-plan.test.mjs \
  test/execution-plan-planner.test.mjs \
  test/execution-plan-tide.test.mjs \
  test/execution-plan-routes.test.mjs \
  test/execution-plan-cli.test.mjs
```

**2026-12-27 实测记录**：

- 上述 5 个测试文件 **31 pass / 0 fail**（含 `validateExecutionPlan` 自身归一化结果的 round-trip 回归：null `target/expect` 不再导致二次校验失败；以及 `facet plan run` 的 6 条用例）。
- 真实 AI：`facet plan propose --harness doubao ...` 生成并保存 `smoke-plan-plan`（`single_session`，1 张 implement 卡 + auto merge，estimatedSessions=2；roles 为 implementer/steward）。
- 真实 CLI：`plan show` 退出 0；`plan apply --db <temp sqlite>` 生成 `bl-smoke-plan-plan--c1` 与 `bl-smoke-plan-plan--merge`；`plan status` 返回 `nextAction="run"`、ready=`c1`、merge `queued`。
- `facet plan run`：`test/execution-plan-cli.test.mjs` 覆盖一步 propose+apply（record 标记 `applied`、`--out` 落盘、返回 `planId/applied/summary`）、`--wave/--fleet/--capacity` 透传到 apply 且导出计划与台账一致、非法 `--capacity` 在规划前以 USAGE exit 2 拒绝（不调用 planner/不落计划/不建库）、planner 失败/非法计划不建 wave 且 exit 1、`--no-save` 返回 USAGE exit 2、`facet/cli/facet.js` 顶层 `facet plan run` 分派可用。

## 8. 已知边界

- `apply --force` 目前会被 taskId 预检查 `TASK_DUPLICATE` 拦住：同一 planId 重复物化尚未设计新 wave/taskId 语义，因此 `--force` 暂不等价于可以重建。
- `run` 与 `apply` 共享该边界：同一 planId 再次 `run` 会因已 applied 返回 `PLAN_ALREADY_APPLIED`（exit 1，`--force` 仍受 `TASK_DUPLICATE` 限制）。
- `propose` 默认只尝试 1 次；可显式 `--attempts 2..5` 让规划器带错误重试。
- `dsh` harness 当前走平台网关 `/v1/messages` 不兼容（`TURN_FAILED`），planner runner 默认使用 `doubao`。
- 计划是 AI 生成的调度建议，真正的 Tide 卡仍需经现有调度/验证/RBAC 门禁，不会跳过任何已验证的 gate。

## 相关

- 规范驱动 Harness 总览：`docs/spec-driven-harness.md`
- 能力层与运行时装配：`docs/capability-runtime.md`
- Goal Loop：`openspec/specs/goal-loop/spec.md`