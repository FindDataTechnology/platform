> **2026-11-20 裁决：放弃。** 理由：需与知验台同片对跑，本轮裁决不动。
> 归档目的仅为清出在途清单，内容原样保留于 `changes/archive/`；若将来重启，从归档目录取回即可。

## Why

知验台（law-bench）那边的闭环已经就位：工单可派给舰队、运行台账分来源、机器写面与读面都在
`de35711` / `sha-38ba5c4` 这一片上了产（`register_fleet.py --schema` 8/8、三个机器面从 404 变 401/405）。
但**执行方这一侧只有一半**：

- `switch-fleet-proposals-to-domain-inbox` 给了草案一个出口（`bench_proposal_submit`），
  舰队能**交**产物；
- 它能**看**有什么活等着它吗？不能。能**领**吗？不能。能**关单**吗？不能。能**报一轮干了什么**吗？不能。

于是「工单派给舰队」在 paas 侧等于不存在：单子落在知验台，而舰队既看不见也不会去领——
闭环的那一格仍然要求一个人把工单内容抄进提示词。`openspec/program.md`（law-bench-internal）
把这件事列为 P1 的 paas 半边，且写明「两侧必须同片上产」。

## What Changes

- **新增 `lib/bench-ops-client.js`**：四个指令式函数，一个面一个——
  `listWorkOrders` / `claimWorkOrder` / `completeWorkOrder` / `recordRun`。
  目标与凭据只来自 env（`BENCH_URL` / `BENCH_CONSUMER_TOKEN` / `BENCH_PROPOSAL_DOMAIN`），
  与既有的提案客户端同一套；`transport` 是注入缝，契约测试不开 socket。
- **新增 stdio MCP 模块 `server/bench-ops-mcp.js`**：四个工具
  `bench_work_order_list` / `bench_work_order_claim` / `bench_work_order_complete` / `bench_run_report`。
  工具面只暴露入口，授权闸在对端。
- **接线进 `mcp.example.json`**：`bench-ops` 条目，三条 `envRefs` 显式转发
  （dsh 子进程会擦除形似凭据的环境名，含 `*TOKEN*`；只写环境里过不了这一跳）。
- **身份不由配置给**：`fleet_ref` 取自 `list` 的响应（对端刚认证过的就是它），
  `runner_ref` 由 `fleet:<fleet_ref>/<post>#<round>` 拼出。**不接受手写前缀**——
  手写前缀就是「把一笔回写记到没跑它的舰队头上」的入口。
- **404 的两种含义分开报**：裸 404（正文没有域/工单）＝**该面未上线**（等对端滚版或改
  `BENCH_URL`，别去查凭据）；正文点名域或工单＝**东西不存在**。403＝不是本舰队的活；
  409＝别人已认领或尚未认领；422＝报送体不在四态内。四类处置各不相同，所以必须分开。

## Non-goals

- **不做**知验台直接调度（推任务）。派单只到工单，执行节奏归舰队自己的 cron。
- **不改**知验台的契约：四个端点已在 `law-bench-internal` 的 `docs/domain-proposal-contract.md`
  与 `scripts/fleet_client.py` 里定死；本 change 只做客户端。
- **不做** ontology 拉取面（那是消费方 `bench_pull` 的契约，另一枚凭据职责）。
- **不写**知识单元：`complete` 只记录「活干完了」，产物要不要变成知识仍由域负责人确认。

## Impact

- 受影响规格：新增 `bench-ops-tools`。
- 受影响代码：`lib/bench-ops-client.js`（新）、`server/bench-ops-mcp.js`（新）、
  `scripts/test-bench-ops-client.mjs`（新）、`mcp.example.json`（加一条）。
- 配置面：舰队要能跑这四个工具，需要 `BENCH_URL` / `BENCH_CONSUMER_TOKEN` /
  `BENCH_PROPOSAL_DOMAIN` 三项已注入（与 `bench-proposal` 同三项，无新增凭据）。
- 风险：工具面是**能力授予**。四个工具只对已 `kind='fleet'` 的登记生效，且只能碰自己的工单与
  自己的来源；但把它们挂进某个舰队前，应先确认该舰队确实在被派单。
