# Design

## Context

见 proposal.md — Why。决定实现形状的事实：

- `conversation-contract` 已把 turn/block 与 adapter 边界定死（传输无关、adapter 可替换）——fork 是「同一个 turn 模型的派生」，不是新模型。
- dsh-bridge 的 resume 是「继续同会话」（server.js:1913 注释；dsh-bridge.js:476「LIVE session refuses resume」），**≠ 历史注入**。这是本设计最大的未知，第一步必须是 spike。
- `agent-fork-lineage` 的五条纪律（fork 不 confer official、lineage stamped/validated/preserved、读面显示、跨域写落用户域）是现成词汇，直接复用。
- chat-kit 是两宿主单源（facet 经 `@` alias）；fork 入口放这里自动两宿主生效。
- 会话存储：壹座 `chat-history-store`（JSON + SQLite 索引）；facet kernel session 是进程内 map + SSE。两边都需要落 lineage。

## Goals / Non-Goals

**Goals:**
- turn 级 fork：前缀继承、原会话不动、lineage 落账
- 编辑式重跑：预填 + 从 fork 点继续（不重放前缀模型调用）
- 原/新版对照（不覆盖原存储）
- kernel 层契约 + 适配器 fail-closed
- 两宿主共用 chat-kit 组件

**Non-Goals:**
- 不做多分支树形会话 UI（fork 是线性的：一个 fork 一条新线；树形另议）
- 不做「合并回主线」（无此需求）
- 不做跨 agent fork（fork 沿用原会话的 preset/harness；换 agent 走既有 set_agent）
- 不改 turn/block 模型本身（`conversation-contract` 不动）
- dsh 不支持历史注入时不硬造（fail closed + 收窄到 kernel session 路径）

## Decisions

### D1 Spike 先行：dsh 历史注入可行性是 gate

**选择**：任务 1 是一个 spike——构造「新 dsh session + 注入 N 轮历史 + 提问」，验证首个回复是否体现前缀上下文。支持 → 壹座+facet 全量路径；不支持 → fork 仅覆盖 facet kernel session（hosted chat），壹座路径显式标记后续依赖 dsh 升级。

**理由**：proposal 的 Impact 已言明；猜错方向写完整实现再发现 dsh 不支持 = 全废。

**备选**：先写 UI 再补底层——被否（UI 在无 payload 时是假功能）。

### D2 fork 语义固定为「前缀 + 单点编辑」，不做树

**选择**：fork 生成线性新会话；多次 fork 同一轮 = 多条独立线，不合并成树。UI 一次只呈现一条线。

**理由**：编辑器式交互的直觉是「回退到某处重走」，树形分支是 git 级复杂度，当前无需求证据。

**备选**：树形——被否（YAGNI，且 lineage 词汇会复杂化）。

### D3 lineage 用既有会话存储扩展，不新建 ledger

**选择**：`chat-history` 的 session 记录加 `forkedFrom` 字段（JSON + 索引列）；facet kernel session 在内存句柄上携带同字段，hosted 落 `~/.facet` 会话文件。

**理由**：会话记录本来就是我们自己的账；新开 ledger 违反「不造第二本账」。

**备选**：接 agent-fork-lineage 的 ledger——那是 agent manifest 域，语义不同（本变更只借词汇不借存储）。

### D4 对照视图 = 存储双写 + UI 切换，不做 diff 算法

**选择**：重跑结果与原结果都完整存储（原轮不动、新轮新 id 带 `replacesTurnId` 指针）；UI 只做「哪个版本显示」的切换，不做逐字 diff。

**理由**：逐字 diff 对模型输出意义有限（全量重写是常态）；切换已满足「对照」需求。

**备选**：逐字 diff——被否（复杂度高、价值低）。

### D5 组件放 chat-kit 而非 facet-components

**选择**：`ForkableTurn`（轮 wrapper + hover 菜单）与 `VersionToggle` 进 `@finddatatechnology/chat-kit`。

**理由**：chat-kit 是「对话窗口零件」的归属地（facet-components 是工作界面范式）；fork 入口只挂在对话轮上。两包职责边界与既有 spec（web-design-primitives / chat-kit README）一致。

**备选**：facet-components——被否（错层，工作界面包不该懂对话轮）。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| dsh 不支持历史注入 → 壹座路径受阻 | D1 spike 先行；收窄到 kernel session（hosted chat 可全量演示） |
| 重跑时模型看到「原回答」泄漏到新版（前缀含被 fork 轮之后？） | 前缀严格取「fork 轮之前」；被 fork 轮本身不进前缀（它是编辑对象） |
| lineage 显示造成会话列表噪音 | 来源显示放二级信息（副行/详情），列表主行不变 |
| 两宿主会话存储形态不同（JSON vs 内存） | 契约在 kernel 层（`forkSession`），宿主各自实现；测试分两层（kernel 契约单测 + 宿主集成） |
| 编辑后重跑的成本（用户误点产生大量会话） | UI 二次确认（fork 即建新会话前提示）；旧会话可依既有保留期策略回收 |

## Migration Plan

1. **Spike**（任务 1）：dsh 历史注入可行性，产出 yes/no 与证据 → 收窄或全量。
2. kernel `forkSession` 契约 + 单测（假适配器）。
3. chat-kit 组件（ForkableTurn/VersionToggle）+ RTL 测试。
4. facet hosted：`POST /api/session/:id/fork` + ConversationTranscript 接线。
5. 壹座（若 spike 通过）：ChatPage 轮级入口 + chat-history `forkedFrom` 落账。
6. e2e：一条 fork→编辑→重跑→对照的完整链路。
7. 归档；主 specs 增 `conversation-fork-replay`。

## Open Questions

- ~~dsh 历史注入可行性~~ **已决：不支持**（2026-12-11 spike，见 `notes/2026-12-11-dsh-history-injection-spike.md`）。壹座路径在本 change 标 **BLOCKED**，记录「依赖 dsh 历史注入能力」。
- 会话保留期策略是否把 fork 线当作独立会话计数（默认是；如需合并计数另议，不阻塞）。
