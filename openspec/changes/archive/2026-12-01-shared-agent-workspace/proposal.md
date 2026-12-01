# Proposal: shared-agent-workspace

## Why

多条产品线已经能让"一个 agent 在一个工作目录里跑"：壹座有 `project-workspace`（按名建项目目录）、`workspace-selection`（单 runtime 的 cwd 选择）；`agent-runner` 给每个 agent 独立 runtime home 并允许同 pod 多 agent 共驻；`agent-fleet-orchestration` 用 fleet 描述成员与 handoff。**但它们都是单 runtime、单 agent 私有 home 的语义；没有任何一处定义"多个成员 / 多台机器共享同一个可写工作盘并由平台仲裁写入"。**

于是多 agent 迭代同一项目时：事实各存一份、编辑互相覆盖、谁在改什么无人知道、模型端点各配一份连不通。这正是我们手工搭 `fd-workspace-mcp`（共享盘 + POSIX 认领 + 共享模型网关）验证过能解决、但尚未成为产品能力的那一层。本变更把它作为**谦面 / 萬星共用的底座能力**纳入产品，而不是让用户自己装 pip 包。

## What Changes

- 新增**共享工作区（shared workspace）**能力：一个 workspace 盘可被多个成员、多个 runner、多台机器共同访问；写入靠**认领租约**（claim/lease）仲裁，而非共享网络文件系统的锁。
- 认领 SHALL 在**工作区宿主本地**以原子操作裁决（`mkdir`/`O_EXCL`），平台经代理（萬星 runner / 谦面 fleet 动作）发起；租约带心跳与 TTL，过期可夺取，死会话不锁死。
- **多租户隔离**：每个工作区属于单一 owner（用户/团队/部署者），跨工作区互不可见盘与认领。
- 新增**共享模型网关**：宿主经其可达网络暴露模型端点，成员用同一 base url + 身份接入（协议无关转发）。
- 在 `agent-runner` 与 `agent-fleet-orchestration` 接入：fleet member 可声明「共享此工作区」，runner 把成员 cwd 落到该盘并替其认领；workpaces 数据不被误删（沿用既有"不删 workspace 数据"约束）。
- **BREAKING**：无（纯新增能力；既有单 agent 私有 home 语义不变）。

## Capabilities

### New Capabilities
- `shared-agent-workspace`: 多成员/多机器共享一个工作区盘的行为契约——统一事实盘（事实树 + 全文召回）、宿主本地原子认领租约（在跑/停滞/已死三态）、多区域接入（认领永远在宿主本地裁决）、租户隔离、共享模型网关、快照与恢复。

### Modified Capabilities
- `agent-runner`: 新增"成员可加入共享工作区、其写入以认领为前提、runner 代其持有/续租认领"的 requirement；沿用既有 runtime home 与"不删 workspace 数据"约束。
- `agent-fleet-orchestration`: fleet 声明段新增"成员共享此工作区"的字段语义；handoff 产物路径解析到同一共享盘。

## Impact

- **新增**：`paas/openspec/specs/shared-agent-workspace/`；参考实现已存在并可复用——`fd-workspace-mcp`（PyPI 0.5.0，POSIX 认领 + 模型 gateway + `init/join`）。
- **接入点**：`agent-runner` 的 runtime home/工作目录分配；`agent-fleet-orchestration` 的 member 声明；`project-workspace`/`workspace-selection` 作为单机语义的下层被复用，不推翻。
- **萬星**：以借用契约方式消费该能力（不做进程内耦合），与 `wanxing-borrowed-contracts` 纪律一致。
- **不影响**：既有单 agent 私有 home 路径；计费/门面/观测面形状。