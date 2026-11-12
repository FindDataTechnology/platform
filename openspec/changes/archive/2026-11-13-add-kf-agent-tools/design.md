## 上下文

存档通道已有一条成熟的形状：`server/archive/mcp.js`（stdio、只读三工具、`TOOLS` +
`createArchiveTools({db}).call(name, args)` 可脱离传输层测试、`mcp.example.json` 里
库路径走 `envRefs`）。kf 侧有 `kfAgentInput`（已带附件正文）与 `searchKfMessages`
（已联合命中附件），缺的只是把它们暴露出去。

## 决策

### 决策 1：复用 `kfAgentInput`，而不是另写一套消息整形

`kfAgentInput` 已经做了三件正确的事：只留 `peer`、给附件挂 `attachment{status,...}`、
按上限截断。工具面再写一遍就是第二份口径，迟早漂移。所以 `kf_messages` 直接调它。

要带本方发言时用 `origin` 参数走 `listKfMessages`，但**系统事件仍然按原口径丢弃**——
让 agent 对着"客户已进入会话"写一段回答，是这条通道最早的坑之一。

### 决策 2：四个工具，都只读

`kf_conversations` / `kf_messages` / `kf_search` / `kf_attachment`。

不提供：拉取（会发起外部请求）、下载附件（外部副作用 + 阻塞）、发送（对外动作）。
MCP 面不给这些口子，"给客户发消息只有 `reply --confirm`"这条约束才在工具层也成立。

### 决策 3：`kf_attachment` 单独存在，而不是只靠 `kf_messages` 带正文

`kf_messages` 每条最多带 4000 字符；一张表可能两万字符。agent 先看摘要、需要时再对
那条消息单独取全文，比一次性把整批附件灌进上下文省得多。这也与 HTTP 面 `/attachment`
同口径：**只查已落库的抽取结果**，不下载、不现场解析。

### 决策 4：未落库/未抽取要说原因

`kf_attachment` 取不到时返回 `state` + `reason`，不返回空串。存档那边已经吃过这个教训：
空数组/空串会让 agent 换个角度重试，明说才会停手。

## 风险

| 风险 | 处置 |
|---|---|
| stdout 掺日志会破坏 JSON-RPC | 与存档 MCP 同处理：`console.log` 重定向到 stderr，用例断言 stdout 纯净 |
| 库不存在时启动即崩 | 打开时建 schema（`ensureKfSchema`），空库返回空列表而不是报错 |
| 工具面被误接成"自动回复" | 没有发送工具；发送仍是 CLI 显式入口 |
