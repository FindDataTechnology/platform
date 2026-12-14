# Design: shared-agent-workspace

## Context

动机见 `proposal.md`。约束与已存在的事实：

- 已有多层单 agent 工作目录语义：`project-workspace`（按名建目录）、`workspace-selection`（单 runtime cwd，`AGENT_WORKSPACE` pin）、`agent-runner` 的私有 runtime home 与 `Declared data workspaces are writable under the session sandbox`、`agent-fleet-orchestration` 的成员/handoff。它们**都不覆盖"多成员共享同一可写盘且互斥编辑"**。
- 参考实现已存在并经真机验证：`fd-workspace-mcp`（PyPI 0.5.0）——POSIX 原子认领（`mkdir` + `touch` 心跳 + TTL 过期夺取 + 三态）、共享模型网关（协议透传、双协议口）、`init/join` 配置层、snapshot/restore、`agents` 探针。三台异构机（macOS/Linux/Windows）实测协同迭代成功。
- 两仓纪律：萬星对本能力只走**借用契约、HTTP、不做进程内耦合**（`wanxing-borrowed-contracts`）。认领解析到既有租约词表（`agent-turn-claim` 的心跳/TTL/终态），但载体是本地文件而非 DB 行——二者是姊妹面。

## Goals / Non-Goals

**Goals**
- 把"共享盘 + 认领 + 共享模型 + 隔离 + 快照恢复"作为**独立底座**（#3），由 runner/fleet 按契约借用，而非塞进某一个产品。
- 认领正确性不依赖网络文件系统锁；远端成员与就地成员裁决一致。
- 既有单 agent 私有 home 路径**逐字节不变**（增量能力）。

**Non-Goals**
- 不做多点高可用；可用性可短暂中断，数据靠"版本控制远端 + 对象存储快照"两条恢复路。
- 不引入向量库（事实召回用全文检索，语料为 MB 级）。
- 不改 meter/facade/观测量面形状。

## Decisions

### D1. 底座独立成服务（#3），runner/fleet 借用

新增一个共享工作区服务（认领/事实盘/模型网关注册 + 快照），以 HTTP 面暴露；`agent-runner` 与 `agent-fleet-orchestration` 经显式契约消费，不做进程内耦合。理由：两仓都信奉"借用契约、env 可重指"，且同一能力要被谦面与萬星**同时**需要，塞进任一方都会让另一方耦合。
- 备选：塞进萬星 runner（否，绑死平台、BYO 不可用）；塞进谦面 pack（否，市场/编制层不是运行时，认领锁仍无处落地）。

### D2. 认领 = 宿主本地 `mkdir`，平台代理但必须落本地

认领动作由平台（runner/fleet 动作）代理发起，但**原子裁决落在工作区宿主本地的文件系统**（`mkdir`/`O_EXCL`）。远端成员经网络访问编辑，认领仍回宿主本地执行。理由：NFS 跨客户端锁不可靠；本地 `mkdir` 是单一裁决点。
- 词表对齐 `agent-turn-claim`（心跳有界间隔、TTL > 心跳×N、在跑/停滞/已死三态、过期清扫），但对象是文件系统上的工作单元，载体为目录 + 心跳文件。

### D3. runner 接入点 = 既有 data-workspace 声明的"shared"变体

`agent-runner` 的 `Declared data workspaces are writable under the session sandbox` 已给出沙箱可写根。新增：descriptor 可把该 data workspace 标为 **shared**，此时成员落到同一权威目录而非私有 home；runner 代成员持认领、续心跳、完工释放。不标 shared 时沙箱与 launch 参数**不变**（红证：既有测试套件等价）。

### D4. fleet 接入点 = orchestration 段的可选共享工作区引用

`orchestration` 段新增可选共享工作区引用；声明同该工作区的岗位视为共享盘。handoff 产物路径解析到共享工作区相对路径。未声明时逐字节等价。

### D5. 共享模型网关 = 独立转发，双协议口

宿主经其网络可达地址暴露模型端点；转发对上游协议透明；不同 harness 协议经各自端口接入（如 Anthropic 与 OpenAI 兼容各一口）。成员用同一 base 地址 + 身份。gateway 与认领服务同属底座，但可独立部署/滚动。

### D6. 隔离 = 单所有者 + env 可重指

每个工作区属单一 owner；底座服务按 owner 分区（盘 + 认领 + 模型凭据），跨 owner 互不可见。所有上游地址/凭据 env 可重指，便于多租户部署。

## Risks / Trade-offs

- **宿主单点（可用性中断）** → 接受（成本优先）；数据靠 D7 两条恢复路；认领带 TTL 不死锁。
- **runner 沙箱与共享盘的写根冲突** → 用既有 `Declared data workspaces are writable under the session sandbox` 作为唯一写根来源，schema 化 shared 变体；红证为"未声明逐字节等价"。
- **模型网关绑在宿主本地上游** → 文档化为前提；上游不可达则无 magic（非本能力缺陷，是部署前提）。
- **与 `agent-turn-claim` 混淆** → 明确：那是回合执行面的 DB 租约（计量/裁决），本能力是文件系统上的**编辑认领**；复用词表不复制表。
- **多 owner 共享同一物理宿主** → 目录/凭据按 owner 分区并在服务层校验，防跨租户可见。

## Migration Plan

1. 抽出 `fd-workspace-mcp` 的认领/网关/快照为可部署服务（HTTP 面），保留 CLI 供 BYO。
2. `agent-runner`：在 data-workspace descriptor 增加 `shared` 变体，接 D3；对未声明的部署跑既有等价测试。
3. `agent-fleet-orchestration`：orchestration 段增加共享工作区引用，接 D4。
4. 萬星以借用契约消费（env 重指），不改进程内代码路径。
回滚：任一层独立可停——服务不部署则 runner/fleet 的 shared 变体不可用，但既有私有 home 路径不受影响。

## Open Questions

- runner 的 `shared` 变体是否需要 schema 级的新字段名，还是复用既有 data-workspace 声明的布尔位？（实现前定，不影响 spec 行为）
- ~~底座服务鉴权方式~~ **已定（实现时）**：独立签发的工作区 token（HMAC、按租户、`*`=平台级），设 `FD_WORKSPACE_SECRET` 时强制；以后可把平台侧接到 runner service credential。