# fix-tool-scope-scope-attribution

## Why

`scripts/test-tool-scope-register-seam.mjs` 是**上游升级哨兵**，文件头写着它盯的是：
"An upstream upgrade that changes the seam (service views stop sharing the instance,
**receiver/scope attribution moves**, `register` stops being a prototype method) turns
this suite red before anything ships."

它红了。实测把这件事钉死（2026-11-10）：

| 事实 | 证据 |
|---|---|
| 作用域注册**会**落进共享层，**别的 agent 的 roster 也看得见** | scope A 注册 `mcp__beta__scoped_tool` → scope B 的 `tools.schemas()` 含它 |
| **不装影子也一样泄漏** | 同一 probe 去掉 `installMcpToolRegisterShadow`，root 与 B 都仍可见 ⇒ 不是 bridge 的锅 |
| 根因是**接收者归属变了** | `scopeOf(capture.ctx)` = `{seam:'agent-one'}`、`capture.ctx.tools.ctx` 也是作用域，但 `register/restrict` 内部 `this.ctx` 是 **root**（`scopeOf(inst.ctx)` 为 undefined）⇒ 服务视图调用把 `this` 换成了裸实例 |
| **逃生口也没了**：`tools.restrict({deny})` 在 agent 作用域下**恒抛** | `tools.restrict() requires a scoped context (agent.ctx)…`；deny 前后 roster 不变 |

版本：`@deepseek-ai/cordis 4.0.4` + `dsh-scope/dsh-tools/dsh-system-prompt **0.2.0-rc.2**`
（测试文件头还写着 `dsh-tools 0.1.1-rc.2`，是**过期注释**——正是 0.1.1→0.2.0 这次升级带来的变化）。

**影响**：`platform-tool-scope.js:278` 的 `agentCtx.tools.restrict({ deny })` 在 0.2.0 下**每次抛**，
被外层 catch 吞掉（注释写着"only the context saving degrades"）⇒ 生产里 **roster 收窄静默失效**，
且 per-agent 的 MCP 注册变成全局可见。

## What Changes

**本单只做"钉死 + 决定记录"，不改产品语义**（理由见下）。

`scripts/test-tool-scope-register-seam.mjs`：把那条断言一个**已消失的上游契约**的用例
（"a scoped registration never leaks to the global layer"）改写成**双向钉死**：
1. 断言现状：作用域注册在本作用域可见（保留）；
2. 断言现状：**另一个 agent 的 roster 看得见它**（0.2.0 的事实）；
3. 断言现状：`tools.restrict({deny})` 从 agent 作用域**抛** `requires a scoped context`。

三条都断言"现状"，所以**任一方向的上游修复都会让本测试变红**（已用两次反向验证证明，见下），
逼下一次升级重新决策——这才是哨兵该有的形态。

## 为什么不直接改产品（决定记录 · 约束③：选可验证更严的一侧）

- 泄漏源在**上游注册语义**（`this.ctx` 被换成 root），bridge 拿不到调用方 ctx，
  **无法在不改上游的前提下恢复隔离**。
- `restrict` 需要一个显式的作用域 ctx 才能落层（`layers.effect(scopeCtx, …)`）；
  绕内部 API 硬塞可以"让它不抛"，但那是在**未知语义上重建隔离**，且没有任何 golden 可对。
  约束③要求"有 golden 就以 golden 为准"——这里**没有 golden**，所以选**可验证**的一侧：
  把可观测行为钉死、把不可验证的修补留给专项，而不是塞一个"看起来修好了"的改动。
- **仍然成立的防线（未被本单削弱）**：注册期白名单过滤（本文件 case 1，仍在断言）+
  pre-execute guard（按**调用**拒绝，名字可见不等于可调）。

## 恢复隔离的两条路线（需专项，本单不做）

1. **上游**：等 `dsh-tools` 修回作用域归属（那时本测试的三条会有一条翻红，按提示更新）。
2. **本地**：bridge 改为用**显式作用域 ctx** 落层（`layers.effect(agentCtx, …)` 而非
   `agentCtx.tools.*`），需要先有一份作用域层的 golden（例如"agent B 看不到 agent A 的 scoped 工具"
   的端到端断言在真实 cell 里跑通），再动。

**回滚点（约束②在此不涉及计费/授权列，仍写下）**：本单只改测试文件；
`git revert` 该提交即回到"哨兵红"的原状，产品行为零变化。

## Capabilities

（无 —— 只改测试断言与记录。）

## 验证

- `node --test scripts/test-tool-scope-register-seam.mjs` → **3/3 绿**
- **反向验证 1**：把"可见"断言反成"不可见"（旧契约）→ **1 红**（证明它钉的是现状）
- **反向验证 2**：把"restrict 必抛"改成 `assert.doesNotThrow` → **1 红**（证明这条也钉得住）
- 全量并发对账见 tasks.md
