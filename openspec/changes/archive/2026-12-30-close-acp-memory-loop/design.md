# Design：ACP 记忆闭环

## D1 解耦：mount 与 capture 是两个能力

`config.js` 已有 `memoryEnabled / memoryUrl / memoryToken`。改为：

- `memoryMount` = `Boolean(memoryUrl && memoryToken)`（工具面，永远可独立开启）
- `memoryCapture` = `memoryMount && memoryEnabled`（采集面，需要显式 ENABLED）

`manager.js` 里把 `this.memory` 拆成 `this.memoryCapture`（MemoryCapture 实例）与 `this.memoryMount`（{url, token}）。ACP 挂载判断改 `this.memoryMount`；`observe()` 调用改 `this.memoryCapture?.observe`。dsh 车道同步改，保持单一语义。

## D2 开场召回：preface 三级降级

`agent-runner/memory-preface.js`：

- 一级：`GET {url}/digest?namespace=...&budget=...`（服务端已渲染块，带 token 的 Bearer）
- 二级：`GET {url}/pages?project=...&limit=8`，客户端拼 `## 岗位记忆（近期）` 列表（标题 + 路径 + 时间）
- 三级：空串（返回 `{text:"", source:"absent"}`），逐级一条 warn。

超时 1200ms、总预算 `AGENT_RUNNER_MEMORY_PREFACE_CHARS`（默认 1200 字符），超预算按行裁剪并带 `…` 标记。任何异常都不抛。

## D3 注入点

- claude/codex（尊重 `_meta.systemPrompt.append`）：preface 拼在 `acpSystemPrompt` 尾部。
- doubao/kimi（不认 `_meta`）：preface 拼在首轮 prompt 前缀（与 `promptForHarness` 同语义），并在会话记录中标记 `memoryPrefaceDelivered:"prompt-prefix"`。
- 两者都写 `spawnSpec.memoryPreface = {source, entries, chars}`，落进 `harness_runtime_executions.metadata`（已有写点复用）。

## D4 定投队列：spool

`MemoryCapture` 增加 `spoolPath`（默认 `~/.facet/spool/memory-capture.jsonl`，env 覆盖）。`#flush` 失败时把该批追加进 spool（有界 2000 行，超出丢最旧并计数），`drain()` 先重投 spool 再投内存队列。文件写失败只 warn，不影响回合。

## D5 纪律文本

`agent-runner/memory-discipline-acp.js` 导出 `ACP_MEMORY_OVERLAY`，在 `MEMORY_DISCIPLINE` 之后追加：

- 开场若上下文里已有 `## 岗位记忆` 块则直接使用；
- 没有则先调 `memory_recent`（或 `memory_handoff_list`），不要假设"系统会自动带上"；
- 明确列出本会话真实挂载的工具名。

## 风险

- preface 增加首轮延迟（上限 1200ms，可 `AGENT_RUNNER_MEMORY_PREFACE=0` 关）。
- doubao prompt 前缀会让首轮长一点；预算上限控制。
- spool 是本地文件，多 worker 并发写需 O_APPEND 单行写（已按行 append）。
