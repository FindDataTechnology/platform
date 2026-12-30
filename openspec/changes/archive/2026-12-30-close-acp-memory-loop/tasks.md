# Tasks：ACP 记忆闭环

## 1. 解耦

- [x] 1.1 `agent-runner/config.js`：导出 `memoryMount`（url+token 即可）与 `memoryCaptureEnabled`。
- [x] 1.2 `agent-runner/manager.js`：拆 `this.memoryMount` / `this.memoryCapture`，ACP 与 dsh 两处挂载判断改用 mount，采集调用改用 capture。

## 2. 开场召回

- [x] 2.1 `agent-runner/memory-preface.js`：三级降级 + 预算裁剪 + 逐级 warn，导出 `buildMemoryPreface` 与 `renderPrefaceMarkdown`。
- [x] 2.2 `agent-runner/manager.js#spawnAcpChild`：preface 注入 `acpSystemPrompt`（尊重 `_meta` 的 harness）或首轮 prompt 前缀（doubao/kimi）。
- [x] 2.3 `agent-runner/harness/acp.js`：`spawnSpec.memoryPrefacePrefix` 在首轮 `session/prompt` 前置，且只前置一次。
- [x] 2.4 `agent-runner/memory-discipline-acp.js`：`ACP_MEMORY_OVERLAY` 追加，纠正"自动带上"表述。

## 3. 定投队列

- [x] 3.1 `agent-runner/memory-capture.js`：失败落 spool（有界 2000 行），`drain` 先重投 spool。
- [x] 3.2 `agent-runner/config.js`：`AGENT_RUNNER_MEMORY_SPOOL` 覆盖路径。

## 4. 测试与探针

- [x] 4.1 `test/acp-memory-loop.test.mjs`：解耦开关矩阵、preface 三级降级（fake fetch）、spool 重投幂等、overlay 文案断言。
- [x] 4.2 `scripts/probe-acp-memory-loop.mjs`：真实 HTTP 打 49375，断言 preface 非空且含条目标题；失败时输出 `absent`。
- [x] 4.3 既有 `agent-runner/test/memory.test.mjs` 回归通过。

## 5. 上线与可见面

- [x] 5.1 runtime 更新到本分支，`/api/health` 200。（见 evidence.md §1）
- [x] 5.2 真实 ACP 会话首轮日志含 `memoryPreface`（source/entries/chars）。
      在线上部署产物 `aa9c3fcd5697` 上按 manager 的真实调用序列取证：mint 403 → 回落 runner token → `source=mcp-recent entries=8 chars=1023 elapsed=1734ms`，首条为生产记忆里真实的 sprint 记录。1734ms 也证明 2500ms 超时修复是必要的（1200ms 会 abort 成空召回）。证据见 `evidence-production-wiring.md`。chat CLI 车道不构造记忆配置，preface 只在 manager 车道出现，属既有设计。
- [x] 5.3 本机 spool 积压按设计回收，`memory.observations` 计数增长可查。
      探针场景 `ac-acp-memory-spool-durable`：服务不可达时 events 落盘（`persisted=true`），恢复后 replay 经真实 `/capture` 投递，spool 被清空（`cleared=true`），并校验服务端自报 `stored` 之和 > 0 —— 观察项确实落库，而不是只看文件消失。

- [x] 5.4 生产（集群 runner）首轮实证：ACP spawn 每次留一行 `memory preface <source> entries=N chars=M (mount=…, preface=…)`，且真实 A2A `message/send` 打到 `packs-eMdGueipICw-rZhkuilSLg-acp-report`（runner-c:8894）后日志出现 `memory preface delivered on first turn (1055 chars)`。
      取证与两轮修法（sha-19faabc 观测日志 → 发现 registry 丢 `memoryPrefacePrefix` → sha-a38e40a 修复并实证）见 `evidence-production-wiring.md` §生产首轮实证（2026-12-31）。
