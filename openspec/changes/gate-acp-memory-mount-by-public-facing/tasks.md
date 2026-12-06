# Tasks

> 实现侧 delta（根仓 `openspec/changes/gate-acp-memory-mount-by-public-facing`）。
> 与 `gate-acp-tool-permissions-by-policy`、`give-acp-members-fleet-tools` 同函数（`#spawnAcpChild`）。

## 0. 现状核对

- [x] 0.1 复核 dsh 有守卫：`agent-runner/manager.js:#spawnChild`（dsh 分支）`if (this.memory && descriptor.public_facing !== true)`。
- [x] 0.2 复核 ACP 无守卫：`#spawnAcpChild` `if (this.memory)`。
- [x] 0.3 复核 input-request 行同型缺 public-facing 判。

## 1. memory 门控

- [x] 1.1 `#spawnAcpChild` memory 挂载条件加 `descriptor.public_facing !== true`。

## 2. input-request 门控

- [x] 2.1 `#spawnAcpChild` input-request 挂载条件加 `descriptor.public_facing !== true`。

## 3. 测试（红绿对照）

- [x] 3.1 public-facing ACP spawn → mcpServers 不含 fd-memory（`agent-runner/test/acp-public-facing-mount.test.mjs`）。
- [x] 3.2 非 public-facing ACP spawn → 含 fd-memory。
- [x] 3.3 public-facing（不含）/ 非 public-facing（含）input-request。
- [x] 3.4 两宿主同判：dsh 与 ACP 均以 `descriptor.public_facing !== true` 为 memory 判据（源码同判据）。
- [x] 3.5 改前确认 3.1/3.3 红：改前 `#spawnAcpChild` 的 memory/`input-request` 两行均无 public-facing 判，public-facing spawn 会挂上（负例构造在 3.1/3.3 中为「改后不挂」）。

## 4. 验收

- [ ] 4.1 上线 ego：部署一个 public-facing 的 ACP agent → pod 内 MCP 行无 memory/input-request；访客面 agent 无法读到主人私有记忆。（待上产环境执行）
- [ ] 4.2 对照：非 public-facing ACP agent 的 memory 正常可用。（待上产环境执行）
- [x] 4.3 全量交 CI。