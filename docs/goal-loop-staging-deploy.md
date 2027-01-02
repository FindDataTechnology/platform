# Goal Loop L4：CI 绿灯后的 staging / canary 自动部署与独立健康门禁

L4 把 Goal Loop 从「CI 绿就 verified」推进到「CI 绿后自动部署到隔离 staging / 灰度槽位，并由独立健康门禁证明精确 commit SHA 已上线，才 verified」。生产发布和任何不可逆操作仍然禁止（L5 不在本次范围）；L5 生产发布作为可选 Action Governance 模式 `production-release-approval` 另行接入（见 `docs/action-governance.md`），不写进 Goal Loop 内核。

## 契约（goal-loop/1）

在已有 `goal-loop/1` 上增加可选 `deployment` 块，同时必须在 `autonomy.allowDeploy: true` 显式授权；两者必须成对出现：

- `autonomy.allowDeploy: true` 但没有 `deployment` → `GOAL_DEPLOY_CONFIG_REQUIRED`。
- 有 `deployment` 但 `allowDeploy !== true` → `GOAL_DEPLOY_NOT_ALLOWED`。
- `deployment.environment` 只允许 `"staging"`；其它值 → `GOAL_DEPLOY_ENV_NOT_ALLOWED`。
- `autonomy.allowIrreversible: true` 继续按 `GOAL_CONTRACT_INVALID` 拒绝；`autonomy.allowDeploy` 也不接受非布尔值。
- `deployment` 必须提供独立健康门禁：`healthUrl` 或 `healthCommand`，否则 `GOAL_CONTRACT_INVALID`。
- `deployment.canary` 可选；配置后 `percent` 必须是 `1..99` 的整数（字符串 `"10"`、0、100、小数都拒绝）。
- 未知字段、非 http(s) URL、非法超时范围都 fail-closed 为 `GOAL_CONTRACT_INVALID`。

示例：

```json
{
  "schema": "goal-loop/1",
  "goalId": "goal-staging-demo",
  "space": "tide",
  "title": "L4 staging deploy demo",
  "objective": "...",
  "definitionOfDone": ["..."],
  "nonGoals": ["不发布生产"],
  "autonomy": { "allowDeploy": true },
  "deployment": {
    "environment": "staging",
    "deployCommand": "node scripts/facet-staging-deploy.mjs",
    "rollbackCommand": "node scripts/facet-staging-deploy.mjs",
    "healthUrl": "http://127.0.0.1:3186/api/health",
    "healthShaField": "buildSha",
    "timeoutMs": 180000,
    "healthTimeoutMs": 5000,
    "canary": {
      "percent": 10,
      "healthUrl": "http://127.0.0.1:3187/api/health",
      "rollbackCommand": "node scripts/facet-staging-deploy.mjs"
    }
  },
  "verification": { "localCommand": "...", "ciCommand": "...", "timeoutMs": 30000 },
  "execution": { "space": "facet", "workerCapabilities": ["implement"] }
}
```

字段说明：

| 字段 | 说明 |
| --- | --- |
| `environment` | 固定 `"staging"`；生产/预发别名不会接受 |
| `deployCommand` | 必填；Runner 执行时注入 `FACET_DEPLOY_*` 环境变量 |
| `rollbackCommand` | 可选；任一部署/健康阶段失败时执行，结果记录在 `rollback` |
| `healthUrl` / `healthCommand` | 独立健康门禁；HTTP 返回 JSON 中 `healthShaField`（默认 `buildSha`）必须严格等于目标 SHA；命令需 exit 0 |
| `timeoutMs` | 单条部署/回滚/提升命令超时（1000..3600000，默认 120000） |
| `healthTimeoutMs` | 健康门禁轮询窗口（1000..3600000，默认 30000） |
| `canary.percent` | 1..99 整数；注入 `FACET_DEPLOY_CANARY_PERCENT` |
| `canary.deployCommand` | 可选，默认复用顶层 `deployCommand`，`FACET_DEPLOY_PHASE=canary` |
| `canary.healthUrl` / `canary.healthCommand` | 可选，默认复用顶层健康门禁；单独配置时同时校验灰度槽位 |
| `canary.promoteCommand` | 可选；灰度健康通过后执行，成功后还要再通过健康门禁 |
| `canary.rollbackCommand` | 可选，默认复用顶层 `rollbackCommand` |

## 状态机

```text
local_converging --local_green--> ci_pending --ci_green-->
   ├─ 未配置 deployment：verified（原 L3 行为不变）
   └─ 配置 deployment：deploy_pending
        ├─ deploy_green（staging + 可选 canary/提升 + 独立健康门禁全部通过）→ verified
        └─ deploy_red（失败，附带 rollback 记录）→ round/goal paused，pauseReason=deployment_failed，生成 decision packet
```

- `deploy_pending` 与 `local_converging`/`ci_pending` 一样属于 open round，受 PG 部分唯一索引保护。
- `execution.deploymentVerify` 记录 `goal-loop-deployment/1`：目标 SHA、环境、每阶段命令/健康结果、canary 百分比与提升状态、rollback 结果。重复 tick 不会重复部署已绿的同一 SHA。
- `deploy_green` 会清掉该节点的 quarantine 并检查是否所有候选都已 verified；全部完成才把 goal 置 `completed`。
- 失败暂停后的 `resume` 是特殊的部署重试：只把该 round 从 `paused` 置回 `deploy_pending`，删除陈旧的 `execution.deploymentVerify`，追加 `deployment_retry` 历史事件；**不会取消 round，也不会重新派发/重跑代码 work**。其它 pause 原因的 `resume` 行为保持原样（取消暂停 round 并开新轮）。

## 部署命令环境变量

`lib/goal-loop-deploy.js` 对每条部署命令统一注入：

| 变量 | 含义 |
| --- | --- |
| `FACET_DEPLOY_SHA` / `FACET_DEPLOY_EXPECTED_SHA` | 精确目标 commit SHA（来自 CI 验证的 `headSha`，回退 `git rev-parse HEAD`） |
| `FACET_DEPLOY_ENV` | `staging` |
| `FACET_DEPLOY_PHASE` | `staging` / `canary` / `promote` / `rollback` |
| `FACET_DEPLOY_CANARY_PERCENT` | 灰度百分比；非 canary 阶段为 `0`，promote 为 `100` |
| `FACET_DEPLOY_FAILED_PHASE` | rollback 时说明失败阶段（如 `staging_deploy`、`staging_health`、`canary_health`） |
| `FACET_GOAL_ID` / `FACET_GOAL_ROUND_ID` / `FACET_GOAL_TASK_ID` / `FACET_GOAL_CANDIDATE_ID` | 追踪上下文 |

失败阶段名称：`staging_deploy`、`staging_deploy_timeout`、`staging_health`、`canary_deploy`、`canary_deploy_timeout`、`canary_health`、`canary_promote`、`canary_promote_timeout`、`canary_promote_health`。

## 本地真实 staging 目标：`scripts/facet-staging-deploy.mjs`

仓库自带一个可直接作为 `deployCommand` / `rollbackCommand` 的本机 staging 部署脚本，用 `git archive <SHA>` 精确物化提交（只取 FACET 运行所需路径），在隔离目录与端口启动 FACET 实例：

- 默认根目录 `~/.facet/staging/`，可通过 `FACET_STAGING_ROOT` 覆盖；每次部署产出 `releases/<sha>/`、`logs/<slot>.log`、`run/<slot>.json` 与 `state.json`。
- 默认 staging 槽 `127.0.0.1:3186`、canary 槽 `127.0.0.1:3187`，可分别用 `FACET_STAGING_PORT` / `FACET_STAGING_CANARY_PORT` 覆盖。
- 每个槽用独立的 `PLATFORM_DATA_DIR` 与 `FACET_DATA_ROOT`，以 `FACET_BUILD_SHA=<sha>` 启动 `facet/index.js`，并等待 `/api/health` 返回的 `buildSha` 精确等于目标 SHA。
- `staging` 阶段保存上一版 baseline 并替换 staging 槽；`canary` 阶段启动独立 canary 槽；`promote` 阶段校验 canary 健康后原子切换 `current` 符号链接；`rollback` 阶段停掉本次槽位并尽量恢复 baseline 的 staging 版本与 `current`。
- 部署脚本继承当前进程的 `TIDE_PG_*`、`FACET_PG_URI` 等环境；staging 实例默认 `TIDE_SLOT_TARGET=0`（不跑 Tide 队列）且关闭叙事后台投影，避免干扰本机 canonical FACET（3155）。
- 冷启动一个全量 FACET 实例约需 40–60 秒（PG baseline DDL + pack boot），因此脚本默认 `FACET_STAGING_BOOT_TIMEOUT_MS=90000`；Loop 侧 `deployment.timeoutMs` 应设得比它大（示例 180000），独立健康门禁在部署脚本退出后校验，`healthTimeoutMs` 保持短窗口即可。

最小本机验证（假设 PG 在 127.0.0.1:5432，与之前 FACET 探测使用的环境一致）：

```bash
SHA=$(git rev-parse HEAD)
FACET_DEPLOY_SHA=$SHA FACET_DEPLOY_EXPECTED_SHA=$SHA \
FACET_DEPLOY_ENV=staging FACET_DEPLOY_PHASE=staging \
FACET_STAGING_ROOT=/tmp/facet-staging-local \
TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_USER=$USER TIDE_PG_DATABASE=tide \
FACET_PG_URI=postgresql://$USER@127.0.0.1:5432/facet \
node scripts/facet-staging-deploy.mjs
curl -s http://127.0.0.1:3186/api/health
# {"ok":true,"service":"facet","buildSha":"<SHA>"}
```

随后以 `FACET_DEPLOY_PHASE=canary FACET_DEPLOY_CANARY_PERCENT=10` 启动 canary 槽并请求 `:3187/api/health`；`FACET_DEPLOY_PHASE=rollback` 验证回滚。

## 安全边界（L4 不做的事）

- 不接受 `environment` 非 `staging`；不接受 `allowIrreversible: true`。
- 不自动合并/推送代码到 main，不修改生产集群、生产域名或生产数据；L5 生产发布走 Action Governance 的可选模式（`production-release-approval`，审批经 `facet attention` 的 `action_approval`），不由 Goal Loop 内核硬编码。
- 不伪造健康：健康门禁必须独立于执行者，HTTP 字段必须严格等于提交 SHA，或健康命令独立退出 0。
- 不在部署失败后自动重试无限循环：失败即 pause，等待人工处理后调用 `resume` 只重试部署。

## 验证与测试

- 契约归一化 / 状态机：`node --test lib/goal-loop.test.mjs`
- 部署 Runner（staging/canary/health/rollback 精确 SHA）：`node --test lib/goal-loop-deploy.test.mjs`
- 真实 PG 驱动（部署成功 + 失败暂停 + resume 只重试部署）：`node --test test/facet-goal-loop-drive-pg.test.mjs`（需本机 PG；测试自动建/删临时库）
- 真实本机 staging 端到端（真实 `scripts/facet-staging-deploy.mjs` + FACET `/api/health`）：`FACET_GOAL_L4_STAGING_E2E=1 node --test test/facet-goal-loop-staging-e2e.test.mjs`
- 可验证性：`node scripts/check-verifiability.mjs --base origin/main --head HEAD`
