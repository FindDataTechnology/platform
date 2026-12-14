# Tasks

## 1. 降级不选死机

- [x] 1.1 降级/自动选址改为只从 **board 健康行** 里选（`scheduler.pickPlacement`），board 不可达或无可选行时留空，由 `deployToRegistry` 的 `runnerBaseUrl` env 缺省（`AGENT_SERVING_RUNNER_URL`）兜底；删除了 `fleetRows[0]` 盲选。另修 `else if` 只对未打标（`runnerIdBody == null`）生效，避免覆盖 desktop seat 的显式落点。验证：`scripts/test-fleet-placement-fallback.mjs` 的「board blind」用例在旧码选中死行（红），新码落 env 默认（绿）。
- [x] 1.2 `fd-infra-deploy` 删除 runner-b 行（commit `af718a9d`，GitHub main 已推，Gitee 由镜像同步）。同时补了 boot 期 prune：`AGENT_RUNNER_ROWS` 是声明全量，清单里删掉的行会从 `agent_runners` 删除——否则 upsert 只增不删，死行保留旧 `created_at` 永远排第一，配置删除是空操作。真机：`agent-runner-b 0/0`、`agent-runner-c 1/1`、`agent-runner-serving 1/1`；baseUrl 与 pod IP 一致（`100.64.0.14` / `100.64.0.9`）。
- [x] 1.3 负例单测：表首行不可达 → 选址跳过它，不产出指向死机的注册条目（同上测试文件的 blind / healthy 两例；旧码 2 红，新码 3 绿）。

## 2. 验收

- [~] 2.1 真机 board-down 部署一个新 agent：需先滚版新镜像；本次以路由级 board-down（503）部署测试 + 真机 board 取证覆盖代码路径，滚版后按同判据复验。
- [x] 2.2 声明表与实际 runner 一一对应。证据：`kubectl --context cheap -n fd-prod get deploy | grep agent-runner` → `agent-runner-b 0/0`（已从清单删除）、`agent-runner-c 1/1`、`agent-runner-serving 1/1`；真机 board（带 token）只报 `runner-serving` 与 `runner-c`，`runner-b` 缺席。DB 死行在下次启动 prune 时删除。
