# Proposal

## Why

2026-12-06，求职/招聘解决方案以「承诺市场」形态落地：五个谦面套装（需求方、供给方、承诺协议、裁决协议、责任协议）、`fd-commitment-registry` 登记与裁决账、以及每日陈旧扫描 CronJob。它第一次把招聘从「岗位打包 + 简历自述 + 面试口头证明」改成「有边界、有冻结判据、有期限与在险额、由非执行者裁决、通过会过期」的可核承诺；链路已登记为 `electrified`，首条真实账本（`cm-seed20261206` / `v-seed20261206`）已落。

但它没有进入领域解决方案系统：`domain-catalog.json` 的 16 个领域里没有它，`domain-dossiers.json`、`domain-demo-channels.json`、`domain-demo-readiness.json` 也没有；谦面 `#/domains` 看不到它，`check_domain_backing.py` 不核它的套装，`check_domain_catalog.py` 当前还因 `education` 与就绪账本不一致而红。结果是：今天最能说明「谦面卖的是可核能力而不是提示词」的方案，在谦面的方案频道里不可发现、不可试、不可核。`CONTEXT.md` 把谦面定义为执行底座（harness 路由 / 能力路由 pack / 记忆路由 / 经济路由）；承诺市场正是「能力路由 + 经济路由」的样本，不该只以五个套装的形式漂浮在市场里。

同时，现有领域解决方案的「套装背书」只解析展示名，不核套装声明的 MCP server/tool 是否真的在册、是否 `commercial`；「演示就绪」只要求一个可执行通道，不要求覆盖方案声明的整条工具链。承诺市场正好是第一个六 server、追加型账本、双边角色的方案，把这两个缺口暴露出来。

## What Changes

- 新增领域 `commitment-market`（line `facet`，`public`）：目录条目、方案档案、就绪账本行、演示通道证据；结构化绑定五个已上架套装（需求方/供给方 required，三份协议 optional）。
- 新增 `commitment-market-solution` 能力：定义该方案页的双边角色、三态裁决、陈旧、雇主核验三态、首试只读、边界与证据呈现。
- 首试证据取真实账本：`get_commitment("cm-seed20261206")` + `get_verdict("v-seed20261206")`，页面显示「曾通过 / 因判据升版已陈旧」，不手写样例。
- 新增 `commitment_market_probe.py`：覆盖五套装页、登记账种子、雇主三工具（`ia35` 精确信用代码、`wenshu` 无空格正例/带空格反例、`province_wage` 北京 2024=224608），四态退出码，登记进 `chain-probes.json`。
- 修补两个系统闸：`check_domain_backing.py` 增加套装 MCP 闭包（server 在册 + `allowTools` 为 `commercial`）；`domain-demo-readiness` 要求探针覆盖方案声明的每个 server。
- 修补追加型账本的演示纪律：写入演示必须用可清账的演示命名空间或只读，不得向生产账本写演示数据、不得以删除记录当复位。
- 前置修复 `education` 与就绪账本的漂移，使目录闸先回绿，再新增第二个领域。

## Capabilities

### New Capabilities

- `commitment-market-solution`: 求职/招聘方案在谦面方案频道的对外行为——双边角色与套装绑定、三态裁决与陈旧、雇主核验三态、首试只读与写入边界、工具链闭合与边界声明。

### Modified Capabilities

- `domain-solution-dossier`: 套装背书新增 MCP 依赖闭包校验（server 在册、`allowTools` 为 `commercial`）。
- `domain-demo-readiness`: 方案探针必须覆盖声明的每个 MCP server；缺一个判失败而非判不出。
- `domain-demo-vertical-slice`: 追加型账本的写入演示必须可清账或只读，不得写生产账本或删除记录复位。

## Impact

- 数据真源：`fd-infra-deploy/tools/domain-catalog.json`、`domain-dossiers.json`、`domain-demo-readiness.json`、`domain-demo-channels.json`。
- 闸与探针：`check_domain_backing.py`、`domain_demo_readiness.py`、新增 `commitment_market_probe.py`、`chain-probes.json`。
- 三面派生：`fd-official-web/src/data/domains.json`、`paas/web/public/domains.json`、`paas/facet/web/public/domains.json`。
- 谦面 UI：`paas/web/src/components/domain/DomainSolutionView.tsx`（新增 `distinct`/`solves`/三态裁决/雇主三态块，保持壹座现有调用不回归）、`paas/facet/web/src/DomainDetailView.tsx`。
- 既有服务：`fd-commitment-registry`、`fleet-packs/commitment` 不改运行时契约；只读消费。
- 依赖：`facet-solution-channel`（在途）提供 `#/solutions/:id` 与结构化 `packs[]`；本 change 在其之后或并行落地，冲突时以该 change 的目录形状为准。
