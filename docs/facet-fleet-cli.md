# FACET Fleet CLI：跨机器 Goal Loop 自部署（facet-fleet/1）

> 归属：FACET 单一协同内核（Goal Loop / Work 账本 / 租约 / 交付与验证闸门）。
> Tide 是核心编码方案（BDD、Git 交付、CI 验证预设）；万星（Constellation）复用同一内核与 `fleet-controller` 接口，不另建调度状态机。
> 状态：首版（2026-12-29），覆盖控制面循环与 worker 节点常驻，已有单元测试与真实 PG 冒烟。

## 1. 它替代了什么

跨机 Goal Loop 最早用一组每机脚本搭起来：Mac 上的 `goal-driver.sh` + launchd、Windows 上的 `work-node.cmd` + 计划任务、以及手写环境变量。功能可用，但新客户无法直接部署。

`facet fleet` 把这些收进 FACET CLI，只需一份 `facet-fleet/1` JSON 配置：

| 旧的每机脚手架 | FACET 原生替代 |
|---|---|
| `goal-driver.sh`（15s 轮询 active goals → `goal drive`） | `facet fleet up` |
| `work-node.cmd`（拼 `FACET_WORK_*` → `facet work up`） | `facet fleet node up` |
| 手工检查配置/PG/路径 | `facet fleet doctor` |
| 查 goals / work 状态 / 节点心跳 | `facet fleet status` |
| 手写配置 | `facet fleet init` |

`fleet up` 只负责“何时对哪个 active goal 调一次现有 `goal drive`”；轮次状态机、work 租约、候选选择、Git 合并、验证闸门都仍在 `lib/goal-loop-*.js` 与 `packages/facet-kernel/src/work*.js` 中，没有第二套实现。

## 2. 快速开始（新客户）

要求：Node 22+、可访问的 PostgreSQL（或被已有部署复用的 PG）、每台 worker 配好 ACP harness（例如 doubao-cdp / marvis-cdp）。

```bash
# 1) 生成配置模板（默认 ~/.facet/fleet.json，或 FACET_ROOT/fleet.json）
facet fleet init --file ./fleet.json

# 2) 按注释/字段说明填写 controller 与 node 段（见 §3）

# 3) 校验配置、路径与 PG 连通性（不健康退出码 1）
facet fleet doctor --config ./fleet.json --role all

# 4) 查看 goals、work 队列与节点心跳
facet fleet status --config ./fleet.json

# 5) 控制面常驻（Mac/Linux 可交给 launchd/systemd）
facet fleet up --config ./fleet.json

# 6) worker 节点常驻（Windows 可交给计划任务；等价于带配置的 facet work up）
facet fleet node up --config ./fleet.json
```

相对路径（`controller.repo`、`controller.packsDir`、`node.projects.*`）一律相对于配置文件所在目录解析，因此整个部署目录可以打包复制到另一台机器。

## 3. 配置字段（schema `facet-fleet/1`）

一份文件可只写 `controller`（控制机）、只写 `node`（worker），或两段都写。未写的值沿用现有环境变量/默认值；配置里显式写的值优先。

### controller

| 字段 | 说明 |
|---|---|
| `goalUrl` | Goal Loop PG 连接串（`facet goal` 的库） |
| `workUrl` | Work 账本 PG 连接串（可带 `?schema=fleet`） |
| `repo` | 控制机上的中央 clone 目录（用于合并节点交付分支、跑验证） |
| `packsDir` | 可选，packs 目录 |
| `space` | work/goal 空间名，默认 `tide`（模板） |
| `project` / `node` / `role` / `harness` | 可选，透传给 `goal drive` |
| `pollMs` | 轮询间隔，默认 `15000` |
| `maxSteps` | 单次 `goal drive --max-steps`，默认 `12` |
| `gitDelivery.remote` | 节点交付使用的 git remote（HTTP smart git / 裸库地址） |
| `gitDelivery.required` | 无交付是否判失败（默认 `true`） |
| `gitDelivery.branchPrefix` / `baseRef` | 交付分支前缀与基线分支，默认 `facet-work/` / `main` |

### node

| 字段 | 说明 |
|---|---|
| `workUrl` | Work 账本 PG 连接串 |
| `node` | 节点 id（心跳/租约持有者） |
| `space` | 账本空间名 |
| `capabilities` | 节点能力标签数组（如 `["windows","doubao-cdp"]`） |
| `projects` | project id → 本机工作区绝对/相对路径映射 |
| `harness` / `acpSpec` | ACP harness 名称，或完整 ACP spec（字符串或对象）；`acpSpec` 里的 harness 优先生效 |
| `intervalMs` | worker tick 间隔，默认 `30000` |
| `tickTtlMs` / `taskTtlMs` / `nodeStaleMs` | 可选，透传 `facet work up` 的租约/心跳参数 |
| `gitDelivery.enabled` / `remote` / `baseRef` / `branchPrefix` / `reset` / `timeoutMs` | worker 侧 Git 交付准备配置 |

`controllerEnv()` / `nodeEnv()` 只做一件事：把上面字段映射成现有 `FACET_*` 环境变量（`FACET_GOAL_DATABASE_URL`、`FACET_WORK_STORE_URL`、`FACET_WORK_SPACE`、`FACET_WORK_NODE`、`FACET_WORK_ACP_SPEC`、`FACET_WORK_GIT_*`、`FACET_GOAL_DELIVERY_*` 等），不引入第二套配置读取逻辑。

## 4. 命令行为

- `fleet init`：原子写入模板；文件已存在时拒绝覆盖，需 `--force`。
- `fleet doctor`：输出 `fleet-doctor/1` 结构化 `checks`，连接串中的密码脱敏为 `***`；任一 error 级检查失败退出码 1，warn 不阻塞。
- `fleet status`：输出 `fleet-status/1`：按 `--space`（或配置）列 goals（含统计和 open round）、work 任务计数与最近 50 条（按更新时间倒序）、节点上下线（按 `heartbeatAt + staleAfterMs`）。
- `fleet up`：常驻轮询 active goals；逐个调用 `goal drive`；单 goal 异常只记入 `totals.errors` 不拖垮循环；每拍输出一行 `fleet_controller_tick` JSON；支持 `--poll-ms` / `--max-cycles` / `--max-duration-ms` / `--max-steps` / `--space` / `--goal`（只驱动指定目标）以及 SIGINT/SIGTERM 优雅停止。核心循环在 `lib/fleet-controller.js`，可被万星直接调用。
- `fleet node up`：把 `node` 段映射为 `FACET_WORK_*` 与 `--store/--node/--space/--capabilities/--projects/--harness/...` 参数后委托现有 `workMain`（`facet work up`）；额外支持透传 `--root/--space/--harness/--interval-ms/--tool-*` 等参数。

通用选项：`--config <path>`（优先级：`--config` > `FACET_FLEET_CONFIG` > `$FACET_ROOT/fleet.json` > `~/.facet/fleet.json`）、`--json`、`--help`。参数用法错误退出码 2，错误信息为 stderr 上一行 JSON。

## 5. 从旧脚本迁移

1. 按旧 `goal-driver.sh` 和 `work-node.cmd` 里的值生成 `fleet.json`（连接串可只放环境变量/密钥文件，配置用 `FACET_FLEET_CONFIG` 引用）。
2. `fleet doctor --role all` 必须 `healthy: true`。
3. `fleet up --max-cycles 1` 空跑确认能连 PG 且当前 active goals 数量符合预期。
4. 停掉旧服务（launchd `com.finddata.facet-fleet-goal-driver` / Windows `FacetWorkNode`），换成：
   - 控制机：`facet fleet up --config <path>`（launchd/systemd 保持进程存活即可）
   - 节点：`facet fleet node up --config <path>`（Windows 计划任务保持进程存活即可）
5. `fleet status` 观察 goals 推进与节点在线。

## 6. 万星（Constellation）复用约定

- 万星托管/云 Runner 直接调用 `runFleetController()`（或启动带 `fleet.json` 的 `facet fleet up` / `fleet node` 进程），不复制轮询/重试/状态分类逻辑。
- Goal Loop、Work 账本、租约、交付合并、验证闸门仅此一份实现；万星负责云端部署、节点/沙箱生命周期、认证、计费、控制台、日志监控、模型网关。
- 控制循环返回的 `facet-fleet-controller/1` JSON 进度与事件是稳定观测面，可直接接入万星日志/指标。

## 7. 代码与测试位置

- `lib/fleet-config.js`：配置校验、模板、路径/env 映射、URL 脱敏
- `lib/fleet-controller.js`：可复用控制面轮询循环
- `facet/cli/fleet-commands.mjs`：`facet fleet init|doctor|status|up|node`
- `facet/cli/facet.js`：CLI 路由与帮助
- 测试：`test/fleet-config.test.mjs`、`test/fleet-controller.test.mjs`、`facet/cli/fleet-commands.test.mjs`

```bash
node --test test/fleet-config.test.mjs test/fleet-controller.test.mjs facet/cli/fleet-commands.test.mjs
```