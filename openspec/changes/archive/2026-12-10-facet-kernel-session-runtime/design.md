# Design

## Context

See proposal.md — Why。关键现状：

- `packages/facet-kernel/src/harness.js` 已有完整 adapter 契约（`assertAdapter` 校验 `start/turn/stop/pid/capabilities`）+ `createHarnessRegistry`；不是空壳，缺的是"注册真实 adapter + 驱动 turn"的运行层。
- `agent-runner/harness/acp.js` 的 `AcpHarnessAdapter` 已满足该契约（含 `pid()`），本机真机验证可跑一轮。
- `agent-runner/harness/dsh.js` 的 `DshHarnessAdapter` 满足契约，但 `start()` 需要宿主注入 `clientFactory` + 一个 dsh `profile`（壹座 `dsh-profile-template/`）；不能零配置独立起。
- 凭证链在 `packages/facet-kernel/src/economic.js`（reference）+ 宿主 `lib/credential-resolve.js`；链序 request → byok → linePool → serviceDefault。

## Goals / Non-Goals

- **Goal**：内核侧有一个可调用的会话运行层，能注册内置 harness 并跑 turn。
- **Goal**：用户 provider（baseUrl+apiKey）为第一公民，可离线跑通。
- **Non-Goal**：本 change 不提供 CLI（那是 C2 `facet-cli-local-host`）、不提供托管服务（C3）。
- **Non-Goal**：不接管壹座现有 manager 的调度/计量；壹座迁移到消费运行层是后续。

## Decisions

### D1：运行层薄封装，不新增协议

`session.js` 只做三件事：构造 adapter（经 registry/assert）→ 起会话 → 把 `turn/stop/info` 透出。不定义第二套 turn 协议，不复制 adapter 能力表。

- 备选：新建一个全景 session 协议。否决——违反「内核不新增宿主私有概念」。

### D2：ACP 先行、dsh 紧随

C1 验收以 ACP 打通（已真机可跑、零 profile 依赖）；dsh 作为第二内置 harness，需先抽通用最小 profile。两条同一份契约测试，不各自分支。

- 备选：dsh 先行。否决——dsh 抽 profile 牵连壹座私有补丁，风险与工期都大，会拖住整条链路。

### D3：凭证经经济路由解析，env 注入

运行层调经济路由 `resolve(request)` 得 provider，再注入 adapter spawnSpec 的 env。链序复用固定顺序；用户 provider 命中即不回退。

- 备选：运行层自己读 env。否决——绕过经济路由，会与 kernel-host-consumption 的"路由唯一实现归属"冲突。

## Risks / Trade-offs

- [dsh 抽通用 profile 可能牵连壹座私有补丁] → 以 ACP 先交付验收；dsh 抽 profile 单独任务，失败不阻塞 ACP 链路。
- [ACP adapter 需外部二进制 claude-code-acp] → 由宿主（C2 CLI / C3 托管）负责提供 spawnSpec；内核不硬依赖，缺失即报未配置。
- [凭证链在 kernel 与 host 各有一份] → 运行层只调经济路由的 `resolve`，不复制链序逻辑；host 的 `credential-resolve.js` 是实现，kernel reference 是契约。

## Migration Plan

1. 先落 `session.js` + ACP 注册 + 契约测试（ACP 链路绿）。
2. 抽 dsh 最小 profile，补 dsh 注册 + 同套契约测试。
3. 接经济路由 provider 解析 + 断网演练。
4. 回滚：`session.js` 是纯增量导出，删除即回到只有契约的现状，无破坏。

## Open Questions

- 通用 dsh profile 的最小面：只保留「能跑一轮 + provider 注入」所需字段，还是保留 preset/persona？倾向最小面，其余由宿主扩展。
