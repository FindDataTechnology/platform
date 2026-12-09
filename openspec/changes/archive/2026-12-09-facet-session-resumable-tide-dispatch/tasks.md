# Tasks

## 1. facet chat acp + resume + json（已实现，integrate/tide）
- [x] 1.1 `facet chat --harness acp`: openAcpSession 注册 AcpHarnessAdapter（localAcpSpawnSpec('claude')）——实测 `--prompt` 真跑一轮 turn（FACETACPOK/JSONOK）。提交 9479d312a。
- [x] 1.2 `facet chat --resume [sid|last]`: persistChatSessionId→`<work>/.facet-chat-session.json`；resolveChatSessionId→session/resume。实测跨进程：run1 存 PIN 7413 → 新进程 `--resume last` → 答 7413。提交 205c80436。
- [x] 1.3 `facet chat --json`: 单轮结构化结果（含 sessionId 供 dispatch 后 --resume）。提交 d8cb9d9e9。
- [x] 1.4 `acp.js acpCreateMeta`: 抽 _meta 构造 + systemPrompt.append（persona 与 preset 并列），model boot 行为不变。

## 2. tide 经 facet 派发（已实现）
- [x] 2.1 `tide-run-backlog --runner facet`（默认）: runTask shell out `facet chat --harness acp --json --prompt`，解析 JSON → {text,stopReason}；`--runner acp` 保留对照。提交 d8cb9d9e9。
- [x] 2.2 端到端实证：`--changes <c> --runner facet` → dispatching → facet chat 一轮真 ACP → settle(ready)。不 hang。

## 3. 验收
- [x] 3.1 chat 5/0, dispatch 10/0, cli 2/0 测试全绿；biome 干净。
- [x] 3.2 跨进程 resume 实证（PIN 7413 接回）；facet chat --json 单行可被 runner 解析。
- [x] 3.3 openspec validate --strict。
