# Proposal: surface-shared-workspace-across-entries

## Why

`shared-agent-workspace`（已合 main）给了能力核心：一个共享盘 + POSIX 认领 + 共享模型网关，由 `fd-workspace`（本地）/`fd-workspace-service`（多租户 HTTP）提供。但它现在只是"能用"，不是一个用户能上的产品面。用户要的是：**通过壹座 / 谦面 / 萬星 任意入口，就能建一个共享工作区、邀请多个 agent 加入、看着它们协同迭代**。

关键发现：壹座 `/machines` 已经有一整套机器生命周期（配对、名册、健康、期望态收敛、`cell_detail` 上报、解绑），且其 agent 单元是 **cell**（带 `always`/`on_demand`/`ephemeral` 居住策略）。**不重复造机器接入，把共享工作区挂接上去**是成本最低、最贴既有设计的路径。

## What Changes

- 引入**盘地址统一抽象**：工作区就是一个"用户指定的盘地址"——`/local/path`（本机）、`user-host:port`（用户自己的机器）、`ws://<platform>/<id>`（平台托管，萬星计量）。用户只填地址，系统按地址类型自动路由认领到对应宿主；三种情况是同一份 core、同一个 `WORKSPACE_SERVICE_URL`。
- **壹座 /machines 成为首要入口**：机器详情新增「共享工作区」子区——建工作区（默认本机盘）+ 从该机器已登记的 cell/agent 勾选成员；视图展示「谁此刻在认领哪个单元」。**复用既有机器生命周期**（配对/名册/健康/解绑），只加两块：期望态多一个 `workspace` 字段、上报多一个 `workspace_claims` 数组。
- **守三条硬原则**：① 平台不建实时控制通道（云端只存配置 + 收快照，从不下令认领）；② 上报零内容类字段（只有 `{unit, holder, state, age}`）；③ 本地优先（steward 盘离线仍可认领）。
- **cell 生命周期 ↔ 认领生命周期契约**：cell 的 `suspended`/`ephemeral` 到期/`unbound` 迁移 SHALL 释放它持有的认领（防锁泄漏）；`on_demand` 沉睡靠 TTL 过期兜底。
- **谦面 / 萬星复用同一协议**：谦面 = fleet 声明里加"本工作区用盘 X"；萬星 = 部署时选托管盘（平台卷 + 计量）。二者不重复实现认领，只是不同入口。

## Capabilities

### Modified Capabilities
- `fleet-machine-console`: 期望态增加 `workspace` 定义（盘地址 + 成员 agent）；`cell_detail` 上报增加 `workspace_claims` 只读快照；机器详情增加工作区子区与认领观测；认领冲突/停滞作为健康派生信号。
- `shared-agent-workspace`: 增加"盘地址统一抽象"（本地/自托管/平台托管同一协议）与"cell 生命周期释放认领"的契约。

### New Capabilities
- 无（复用既有 `shared-agent-workspace` 与 `fleet-machine-console`）。

## Impact

- **新增**：壹座机器详情的「共享工作区」子区（控制面 + 观测面）；期望态与上报各一个字段。其余全部复用。
- **复用**：`fd-workspace`/`fd-workspace-service`（认领 core）、机器配对/名册/健康/上报/解绑（既有）、萬星借用契约 env（已有 `WORKSPACE_SERVICE_URL`）。
- **依赖**：`shared-agent-workspace` 能力（已合 main，但 change 未归档；本变更在其之上，归档次序需注意）。
- **不影响**：既有单 agent 行为；无内容类字段上行；机器段的"无实时控制通道"原则不破。