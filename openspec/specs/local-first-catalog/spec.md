# local-first-catalog Specification

## Purpose
定义本地目录源契约：本地 facet 的 MCP/agent 目录默认由本地来源构建（已装 pack 声明 + 可选本地快照），远程 registry 降为可选增强——使「本地不依赖我们的服务器」成为结构事实，而非部署约定。

## Requirements

### Requirement: 本地目录默认本地源

facet 的目录面 SHALL 默认从本地来源构建 MCP/agent 清单：(a) 已装 pack 的 `mcpServers` 声明聚合；(b) 若存在本地快照（catalog.json 的 mcp 物种，或 `market-catalog.json` 兜底）则并入。MUST NOT 在未配置远程 registry 时发起任何网络请求获取目录。

#### Scenario: 无网络可得目录

- **WHEN** 本地 facet 启动，`REGISTRY_URL` 未设，已装 ≥1 个带 mcpServers 的 pack，且网络不可达
- **THEN** 目录面显示已装 pack 提供的 MCP 清单（非空、来源标注 local）

#### Scenario: 空态诚实

- **WHEN** 无已装 pack 且无本地快照
- **THEN** 目录面显示「无可装清单」（附如何获取快照的指引），MUST NOT 伪造空成功或远程兜底

### Requirement: 远程 registry 可选增强

`registry-bridge` SHALL 保持既有 API 形状，但调用方改为**可选**：`REGISTRY_URL` 配置时并入远程条目（线上部署的既有行为）；未配置时跳过且不报错。远程失败 SHALL 降级为本地源单独工作（stale-on-failure 同款纪律），MUST NOT 使目录面整体不可用。

#### Scenario: 远程配置时行为不变

- **WHEN** `REGISTRY_URL` 已设且可达
- **THEN** 远程条目并入目录（与变更前逐字段一致）

#### Scenario: 远程失败不拖垮本地

- **WHEN** `REGISTRY_URL` 已设但不可达
- **THEN** 目录面仍由本地源正常提供，远程部分标 unavailable

### Requirement: 目录契约以 catalog.json 物种形状为准

本地源与远程源的条目 SHALL 统一投影为 catalog.json 的物种形状（mcp 物种的字段子集）；消费方（页面、搜索、蓝图 `uses` 校验）MUST NOT 感知来源差异。两源字段不一致时 SHALL 以物种形状为准做投影，MUST NOT 各自定义形状。

#### Scenario: 两源同形

- **WHEN** 同一 MCP server 分别来自本地 pack 声明与远程 registry
- **THEN** 投影后的条目字段集相同（值可不同）

### Requirement: 零依赖链探针

系统 SHALL 提供 `scripts/probe-local-zero-dependency.mjs`（四态退出码）：起本地 facet（无 REGISTRY_URL、无其他我们域名配置）→ 断言目录面非空 → 断言运行期无网络请求指向本组织的服务域名 → 0 全过 / 1 有请求泄漏 / 2 判不出（如环境无法起服务）。

#### Scenario: 探针真实可红

- **WHEN** 人为把 `REGISTRY_URL` 指回我们的域名后跑探针
- **THEN** 探针 exit 1 并列出泄漏的域名与请求

#### Scenario: 探针绿灯有证据

- **WHEN** 干净配置下跑探针
- **THEN** exit 0，输出含目录条目数与「零外部请求」证据行
