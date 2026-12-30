# 可见面证据 · close-acp-memory-loop

记录时间：2026-12-30 13:20–13:35（Asia/Shanghai）

## 1. 合入与部署（任务 5.1）

同 `harden-acp-runtime-boundary/evidence.md`：`gitee/main` 已含 `dad87f3a75`，runtime 自动部署，`/api/health` `buildSha=dad87f3a752ae6f21bbe9d3d8d3501da7d5dd24d`。

部署产物核对：`agent-runner/memory-preface.js`、`agent-runner/memory-discipline-acp.js` 在包内；`agent-runner/harness/acp.js` 含 `memoryPrefacePrefix`。

## 2. 部署产物上的真实记忆探针

`node scripts/probe-acp-memory-loop.mjs`（在 release 目录、打真实 `127.0.0.1:49375` fd-memory）：

- `pass us-collab-context-pack.ac-acp-memory-preface-present`
  实际采样：`## 岗位记忆（开场召回 · fd-memory · 最近条目）` + `- [session] Session probe-sp（2026-12-30） · draft · default/sessions/probe-spool-….md`（source=`mcp-recent`，真实页面标题/日期/tier/path）。
- `pass us-collab-memory-precipitation.ac-acp-memory-spool-durable`

`all scenarios pass`

## 3. 真实 ACP 会话首轮（任务 5.2 · 未完成）

- `facet chat` 车道（`facet/cli/facet.js`）**不构造记忆配置**（无 `memoryUrl`/`memoryToken` 传参），因此 preface 不在 chat 车道出现——该能力只在平台 `agent-runner/manager.js` 车道（broker 派发的 ACP 任务）生效。
- 即使走平台车道，首轮正文仍受同一上游推理 502 阻塞（见 change1 evidence §3）。
- 故 5.2 未勾：preface 生成与渲染已由真实 fd-memory 取证，但「真会话首发文本中包含 preface」这一环尚未取到日志。

## 4. 仍未勾

- 5.2 真实 ACP 会话首轮日志含 `memoryPreface`（source/entries/chars）。
- 5.3 本机 spool 积压按设计回收、`memory.observations` 计数增长（需真实会话产生采集事件；探针只验了 spool 的写入与重投路径）。
- 跨仓遗留（不在本 change 范围）：`MEMORY_DISCIPLINE` 中「开场自动带上最近 note」对 ACP 不成立，文本在 `@finddatatechnology/yongyi-client`；`observe-spool.jsonl` 5000 行积压需手动 `yongyi observe-replay`。
