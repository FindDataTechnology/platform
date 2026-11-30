# Proposal

## Why

谦面的 pack 今天能携带技能、MCP 引用、persona、bot、团队、记忆与知识声明，但知验台（本体与尺子）只是旁挂的 MCP 工具面，不在 pack 的能力模型里，也没有「用官方模板 / 复制自维护 / 分享」的声明。客户基于官方模板迭代出的资产含敏感信息时，需要一个不进 manifest、不进我们服务器的选项。

## What Changes

- 新增顶层 `bench` 声明，与 `memory` / `knowledge` 同级：`mode`（use/fork/share）、`assets`、`source`（name+version+digest）、`store`（platform|customer 枚举）、`fork.diff`、`share.visibility/asset_classes`。
- 校验器与安装/建队落地共用同一份纯模块；未声明 `bench` 时所有既有行为逐字节不变。
- `store` 只允许枚举，地址形态先于枚举拒绝；实际客户库由部署侧绑定解析。
- 安装/建队报告新增 bench 条目与闭集状态（`bound`/`missing`/`awaiting-store-binding`/`unreachable`/`conformance-failed`/`forked`/`published`），缺失绑定无回落。
- 能力面（capability-layer / pillars）新增 `bench` kind 与支柱，读面区分 declared / effective / executed。

## Capabilities

### New Capabilities

- `pack-bench-ability`: `bench` 一节的声明形状与校验、三档语义、存储枚举与无回落、安装/建队报告状态、能力面呈现。

### Modified Capabilities

- `pack-installation`: 安装与建队新增 bench 条目的物化/绑定与报告状态；未声明时行为不变。
- `capability-layer`: 能力条目新增 `bench` kind，沿用 origin/visibility/scope 三轴与 opaque 投影。

## Impact

- `lib/pack-manifest.js` 与新的纯模块 `lib/pack-bench.js`；`pack-store.js` 的 `installPack`；`server/fleet-provisioner.js` 的建队路径。
- 客户存储绑定（照 `fleet_credentials` 的按行凭据模型）与读面指纹。
- `lib/capability-layer.js`、`lib/pack-pillars.js`、市场详情/团队控制台/机器面共用推导。
- 与 `law-bench-internal` 的导入端点、root 契约信封共用格式，不另实现 digest。
