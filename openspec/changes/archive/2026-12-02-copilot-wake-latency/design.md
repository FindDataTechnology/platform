# Design

## Context

见 proposal「Why」。当前相关实现：

- `packages/core/src/store/chat-store.ts`：`user` 回声是用户 turn 的唯一来源（`case "user"` 里 push），发送前只有 `promptInFlight` 闩锁；连接未就绪时 `Composer` 的 `disabled = status !== "connected"` 直接拦住发送。
- `gateway/index.js`：HTTP/WS 代理前 `registry.ensure(user)` 同步等待 cell 唤醒；`suspended` → `starting` → `running` 期间请求被挂住。
- `dsh-profile.js`：`writeMcpPatch`/`writeSkillsPatch`/`writeLlmProfile` 每次都 `atomicWriteTextSync`，无内容比较；唤醒日志里可见先「wrote 15 MCP server(s)」再 spawn。
- `gateway/duty-ring.js`：已有按时刻表唤醒 `suspended` 的机制与冷却/失败记录，可复用做滚动后预热。
- `gateway/spawner.js`：居住策略 `always` / `on_demand` / `ephemeral`；`always` 跳过回收。

## Goals / Non-Goals

**Goals:**

- 冷态发送后 100ms 内界面有可见反馈；唤醒期间界面持续可见进度。
- 典型冷启动的等待被预热与缓存吸收到「多数人感知不到」。
- 唤醒延迟可测量、可报警，滚动后不出现集体冷启动。

**Non-Goals:**

- 不改 WS 线协议（不新增 `user_ack` 之类上游消息）。
- 不把 dsh 换成常驻进程模型；不改变「一个 cell 一个运行时」的隔离。
- 不给匿名/演示 cell 做预热（成本与语义都不对）。

## Decisions

### D1 乐观气泡放在 store 层，用客户端 id 对齐回声

发送时先在 store 里 push 一条 `{clientId, role:"user", text, pending:true}`；收到 `user` 回声时按「同会话 + 文本相同 + 最早未匹配的 pending」合并（把 `pending` 去掉并采用服务器 id）。失败分支（`error` / 回合失败）只把 `pending` 翻成 `failed`，不删消息。

**替代**：在 ChatPage 本地 state 渲染气泡。否决：副驾/主对话/移动端都吃同一份 store，本地 state 会在切会话时丢，且回声对齐逻辑会分叉。

### D2 「唤醒中」是派生状态，不是新协商

界面把「已提交但既无 `turn/start` 也无错误」的 200ms 之后判为唤醒中；展示计时器。就绪或失败后自然收敛。不新增 WS 事件——服务器在 cell 未起时本来就发不出东西，加事件只会把复杂度搬到服务端。

### D3 断连排队在 store，连接恢复即冲刷

`sendPrompt` 在 `status !== "connected"` 时不拒绝：入本地队列（带 `queuedAt`），`onStatus("connected")` 后按序冲刷。TTL 10 分钟；冲刷失败一次后标 `failed` 并保留，不无限重试。发送控件在排队时保持可用（`Composer` 的 `disabled` 改为「streaming 中」而非「未连接」）。

**替代**：服务端队列。否决：cell 都没起，没有可托付的队列宿主；浏览器队列已够用且不新增持久化。

### D4 预热端点：网关 `/api/warm`，异步且幂等

网关暴露 `POST /api/warm`（身份走既有鉴权头），调用 `registry.ensure` 但**立即 202**，ensure 在后台跑；同 email 30 秒内去重，避免每次页面加载都打一次唤醒。宿主三处触发：壳加载完成（idle 回调）、副驾面板打开、输入框聚焦。

**替代**：让宿主直接连 WS 触发唤醒。否决：WS 建连本身会拉起 cell 并占一条连接，预热成本变成「第二条连接 + 完整握手」，还不如显式端点便宜。

### D5 滚动后预热复用 duty-ring，限定活跃集合

网关启动时（以及金丝雀滚动完成信号）对注册表里「`suspended` 且最近流量在 N 小时内的 `on_demand` cell」发起一轮唤醒，并发上限 4、每 cell 冷却 10 分钟，复用 duty-ring 的冷却与失败记录。**默认策略仍是 `on_demand`**：`always` 只作为显式配置留给少数常驻客户，容量账在部署侧算清。

**替代**：全部 `always`。否决：内存与配额随用户数线性增长，且滚动时仍要重建进程，收益不等于零。

### D6 profile 产物按渲染结果哈希跳过重写

在 `atomicWriteTextSync` 前比较「本次将要写入的字节」与磁盘现有字节；相同则跳过写入并记一条 `reused` 日志，同时跳过依赖写入的派生产物（`mcp.shared.json`、工具描述 overlay 的重建）。哈希输入即最终字节，因此凭据轮换、MCP 增删、persona 切换天然使缓存失效——不需要额外的失效表。

**风险控制**：写路径保留一次「内容不等就必须写」的断言测试；`reused` 与 `wrote` 都进唤醒分段日志，缓存永远命中会是可观测的异常而不是静默。

### D7 MCP 预检并行

唤醒时互不依赖的 MCP 可达性预检由串行改为有上限并发（默认 4），失败语义不变（单个 server 不可达只影响它自己）。

### D8 唤醒分段日志与观测

`server.js` 在 cell 启动路径记录 `wake: profile_ms / spawn_ms / handshake_ms / first_signal_ms / total_ms`；网关健康面暴露最近 1h 的 p50/p95 与超预算次数。超预算阈值默认 15s，可配置。

## Risks / Trade-offs

- [乐观气泡与回声对不上 → 重复或错位] → 对齐键限定「同会话 + 文本 + 顺序」，且回声缺失超过 30s 时把 pending 标为未送达；单测覆盖重复回声、乱序回声、失败回声。
- [排队消息过期后用户以为已发] → 过期即显式标记，不静默丢弃。
- [预热把冷启动换成内存尖峰] → 并发上限 4 + 冷却 10 分钟 + 只对近期活跃 owner；观测面记录预热唤醒数。
- [profile 缓存掩盖真实变更] → 输入即字节，变更必写；`reused` 可观测；凭据轮换测试直写。

## Migration Plan

1. P1 乐观气泡 + 唤醒中状态 + 排队发送（web 层，可独立上线，立即消除「没反应」）。
2. P2 `/api/warm` + 三处意图预热（网关 + 宿主）。
3. P3 profile 复用与 MCP 预检并行（唤醒预算下降）。
4. P4 滚动后预热 + 唤醒分段观测。
5. 回滚：每步独立开关（web 用部署开关、预热端点可 404 退化、缓存可用环境变量关闭）。

## Open Questions

- 唤醒预算阈值定为 15s 还是按硬件分档（小机器更宽）——先按 15s 落，观测一周再调。
- 排队消息 TTL 10 分钟是否太长——按真实断连时长分布再看。
