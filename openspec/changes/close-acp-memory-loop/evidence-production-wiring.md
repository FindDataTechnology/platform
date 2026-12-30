# 生产接线证据 · close-acp-memory-loop（2026-12-30 补测）

## 缺口（本轮实测发现）

broker 的 launchd plist 只带 `FACET_MEMORY_WORKBENCH_URL`（门户链接），**没有** `AGENT_RUNNER_MEMORY_URL` / `AGENT_RUNNER_MEMORY_TOKEN`。`agent-runner/config.js` 原来只认这两个名字，于是 `manager.memoryMount = false`：

- 平台车道（broker 派发的 ACP 任务）没有 fd-memory 的 MCP 工具，也没有开场 recall preface。
- 但 Tide 泵注入的 prompt 明确写着「先用 `memory_query` 检索…用 `memory_write_page` 写回」—— 指令要求使用根本不存在的工具，agent 只能跳过或假装。

也就是说：机制在代码层成立，生产车道没接线，指令与能力脱节。这是「长期记忆没成型」的真实原因，不是代码没写。

## 修的什么

1. `agent-runner/config.js`
   - `memoryUrl` 回落链：`AGENT_RUNNER_MEMORY_URL` → `FACET_MEMORY_URL` → `FACET_MEMORY_CREDENTIAL_FILE`（读 `YONGYI_URL`）。
   - `memoryToken` 回落链：`AGENT_RUNNER_MEMORY_TOKEN` → `FACET_MEMORY_TOKEN` → 同文件按 `FACET_MEMORY_IDENTITY`（默认 `claude-code`）取 `YONGYI_TOKEN_<IDENTITY>`。
   - 凭证文件读取失败一律降级为「不挂载」，不影响启动；explicit 名字优先于别名。
   - 目的之一是把 token 留在 `~/.yongyi/env`，不进 plist、不进仓库。
2. broker plist（`~/Library/LaunchAgents/cloud.finddata.facet-broker.plist`，已备份到 `~/.facet/runtime/backups/`）
   - `FACET_MEMORY_CREDENTIAL_FILE=~/.yongyi/env`
   - `FACET_MEMORY_IDENTITY=claude-code`
   - `launchctl kickstart -k` 重启，`/api/health` 恢复 `ok:true`。

## 验证到哪一层

- 单测：`test/acp-memory-loop.test.mjs` 11/11 通过（新增 2 项：别名开挂、凭证文件开挂 + identity 选择 + 读不到降级）。
- 真实凭证文件：`loadConfig({FACET_MEMORY_CREDENTIAL_FILE:"~/.yongyi/env"})` → `{url:"http://127.0.0.1:49375", tokenLen:52, mount:true}`。
- broker 进程：kickstart 后 `pid=67651`，health 正常。
- **未取到**：真实 ACP 任务首轮日志里落的 `memoryPreface` 与 `mcpServers` 里的 fd-memory 行。broker 无对外状态端点可读 mount 状态，且此刻 Tide 泵（`work up --interval-ms 15000`，doubao harness）占满 doubao 会话，直接开会话会撞上 `ACP initialize timed out after 30000ms`。待泵空档或改用 claude-code 伪 agent 验装配。

## 部署与重启（同一轮，补记）

- 推 `gitee/main`：`64988daa…f74d84855a`。
- 第一次部署被 **磁盘水位挡下**：`disk free 2.7 GiB < 4.0 GiB watermark; skipping build`（连续 7 轮 no-op）。清理 `~/.facet/runtime/staging/*`（构建中间产物）+ 非活跃 release `b165fbb…` 后，磁盘回到 9.8 GiB，部署随即完成。
- 部署后核对：`/api/health` `buildSha=f74d84855a`；broker 随 runtime 重启（`pid=88686`）。
- **部署产物上**复验挂载：在 release 目录直接 `loadConfig({FACET_MEMORY_CREDENTIAL_FILE:"~/.yongyi/env", FACET_MEMORY_IDENTITY:"claude-code"})` → `{"url":"http://127.0.0.1:49375","mount":true,"preface":true,"captureEnabled":false}`。

即：平台车道的构造成本行代码在生产释放物里已经能把 fd-memory 挂上（mount/preface 为真，capture 仍按开关默认关闭）；剩下唯一没证的是「真任务首轮 prompt 里出现那段 bullet」，它需要一次不受并发挤压的会话。

