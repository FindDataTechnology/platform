# Proposal

## Why

换到 wake 反馈之后，冷启动的最后一段暴露出来了：`[wake] total=48.9s profile=8.8s spawn+handshake=40.1s`。dsh 的 initialize 握手随 MCP server 数量线性增长（2026-12-01 实测：15 个 → 32.1s、20 个 → 38.4s、41 个 → 64.0s，约 1.6–2.1s/server），而 `dsh-mcp-client` 对每个 server 是「连接 + tools/list」后才算启动完成，没有全局预算：一个连不上的远端 server 会把整个 cell 的「可对话」时间拖到分钟级。profile 侧的 8.8s 里有一半是同一份 patch 被写两次——boot 那次发生在 `MCP_SATELLITE_HOST_URL` 设置之前，host 起来后再写一次，字节必然不同，内容复用永远命中不了。

## What Changes

- **每个 MCP server 有启动预算**：`startupTimeoutMs`（默认 3s，可配）写进每个 `dsh-mcp-client` entry；超时的 server 不阻塞启动，按既有 reconnect 语义晚到或保持不可用，并在诊断里如实标注。
- **启动分级（spike 先行）**：先量「核心 server 集（对话/动作/团队/资料库）→ ready → 其余补挂」的真实握手时间；只有数据证明收益足够才实现「工具面补挂中」状态。
- **profile 单写**：等 satellite host 就绪后只写一次 mcp.patch（含最终 URL），消除同一次唤醒内的重写；复用命中率因此可观测。
- **静态包预热**：服务进程启动后把壳引用的 hashed 资产读一遍（或由部署层预热），消除新 pod 首访 12s 的冷盘下载。
- **观测**：`[wake]` 分段增加 `mcp_ready_ms`（最后一批 server 就绪时间）与 `mcp_timeout_count`。

## Capabilities

### New Capabilities

（无——本次是对既有能力的修订）

### Modified Capabilities

- `cell-mcp-host`: MCP 启动必须有每 server 预算与分级语义；profile patch 在每次唤醒中只写最终形态一次。
- `cell-lifecycle`: 唤醒的「可对话」判定 SHALL NOT 依赖可选 MCP server 全部就绪；唤醒分段 SHALL 覆盖 MCP 就绪。
- `web-shell-resilience`: 冷 pod 首访的壳资产 SHALL 被预热，首屏 MUST NOT 因磁盘冷读多付秒级等待。

## Impact

- `dsh-profile.js`（mcp-client entry 的 `startupTimeoutMs`、单写时序）、`server.js`（wake 分段与 MCP 就绪）、`gateway/index.js`（静态预热钩子）
- `server/ws.js` 与 `web` 端的就绪语义不变（`/api/ready` 仍是唯一判据），但 ready 的含义明确为「可对话」而非「全部工具已挂」
- 非目标：不改 `policy: always` 的默认（容量决策单列）；不改 MCP 工具命名或鉴权
