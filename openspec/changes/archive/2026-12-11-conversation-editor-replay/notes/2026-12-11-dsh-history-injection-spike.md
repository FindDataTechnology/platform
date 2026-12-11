# SPIKE: dsh History Injection Feasibility (2026-12-11)

## Question
Can dsh create a **new session** with an **injected history prefix** (N prior turns), so that the first model response sees that context — as required for "fork from turn N → new session with prefix → edit & replay"?

## Answer: **NO** — dsh does not support history injection for new sessions.

## Evidence

### 1. dsh-sdk-client (`@deepseek-ai/dsh-sdk-client@0.2.2-rc.5`) exposes only:

| Method | Purpose | History Injection? |
|--------|---------|-------------------|
| `prompt(sessionId, contentBlocks)` | Queue user message; creates session if unknown | ❌ Only sends the new user message |
| `resumeSession(sessionId)` | Restore **persisted** session from runtime's store | ❌ Only works for existing session IDs |
| `request(method, params)` | Generic JSON-RPC | ❌ No "create session with seed" method in protocol |

### 2. dsh-sdk-protocol session methods (wire level):

```typescript
// HarnessSdkRequestMap — ONLY these exist:
'session/prompt': { params: SessionPromptParams; result: SessionPromptResult }
'session/resume': { params: SessionResumeParams; result: Record<string, never> }
'session/query': { params: SessionQueryParams; result: SessionQueryResult }
'session/wait': { params: SessionWaitParams; result: Record<string, never> }
'session/working-directory/get': ...
'session/working-directory/set': ...
```

**No method to create a session with a seed/history array.**

### 3. dsh-bridge.js (paas-tide adapter) — lines 793-810:

```javascript
async prompt(sessionId, contentBlocks) {
  return this.#client.prompt(sessionId, contentBlocks);
}

async resumeSession(sessionId) {
  await this.#client.request('session/resume', { sessionId });
}
```

Thin passthrough — no injection capability.

### 4. Underlying dsh-session (`@deepseek-ai/dsh-session`) **DOES** support seeding internally:

```typescript
// Session.create(id, seed?, header?, inheritedEventCount?, projections?)
static create(
  id: SessionId,
  seed?: readonly SessionEvent[],  // ← THIS IS THE SEED (history)
  header?: SessionHeader,
  inheritedEventCount?: SessionLogOffset,
  projections?: readonly SessionMessageProjection[],
): Session
```

But this is **internal to the dsh runtime** (cordis service `ctx.sessions`). The SDK client protocol does not expose it. A session is created lazily on first `session/prompt` with no seed.

## Implications for conversation-editor-replay

| Path | Feasible? | Notes |
|------|-----------|-------|
| **壹座 (paas) via dsh** | ❌ NO | Cannot inject history into new dsh session |
| **facet kernel session (hosted chat)** | ✅ YES | Kernel owns session lifecycle; can implement `forkSession` with custom history injection using its own adapter (not dsh) |
| **ACP-based workers (tide)** | ✅ YES | ACP session journal carries full history; fork = new ACP session + prepend history |

## Scope Decision (per design.md D1)

**Spike conclusion: dsh 不支持历史注入。**

Per design decision D1: **"不支持 → fork 仅覆盖 facet kernel session（hosted chat），壹座路径显式标记后续依赖 dsh 升级"**

### Updated Tasks Scope

- **Task 1.2**: Scope = **facet kernel session only** (hosted `facet chat` / `ConversationTranscript`)
- **Task 2.2**: dsh adapter → **标记为「不支持」**（fail-closed，返回结构化错误）
- **Task 5 (壹座接线)**: **BLOCKED** — 标记「依赖 dsh 历史注入能力」，本 change 不实现
- **Tasks 2-4, 6**: facet kernel + chat-kit + hosted facet 全量实施

## Risk Mitigation

- chat-kit 组件（`ForkableTurn`、`VersionToggle`）两宿主共用，壹座侧可先渲染入口但点击提示「需 dsh 升级」
- lineage 词汇复用 `agent-fork-lineage` 既有五条纪律，不阻塞
- kernel `forkSession` 契约包含 `unsupported` 返回形态，适配器实现时明确报错

---

**结论落笔**: 2026-12-11，spike 完成。下一步：更新 design.md Open Questions、tasks.md 范围同步，开始任务 2（kernel 契约）。