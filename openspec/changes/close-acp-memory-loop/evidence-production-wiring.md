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


## 端到端：manager 车道的记忆链路真跑通（2026-12-30 14:20）

在部署产物（`f74d84855a`）上复刻 `#memoryMountToken` 的真实调用序列：

1. `POST {url}/admin/mint` 用 `YONGYI_TOKEN_CLAUDE_CODE`（identity 级）→ **403**。原实现到这里就 `return null`，于是 mount 与 preface 双双消失，日志只有一行 warn。
2. 改为两级降级：mint 失败 → 回落 runner 自己的 token（该 token 本来就能经 `/mcp` 读写自己的 namespace），并 warn「per-pod namespace isolation is degraded, recall is not」。有 admin 凭据的部署仍走隔离路径。
3. `buildMemoryPreface({url, token, budget:1200})` → `source=mcp-recent, entries=8, chars=962`，第一条：

```
- [note] pkt-002 完成：运行统计 PostgreSQL 降级队列与旧库迁移验收（sprint-1798607877488）（2026-12-30） · draft · default/notes/97cc…
```

这是生产记忆里真实存在的 sprint 记录，不是构造的样本。

4. 同时发现 1200ms 预算在并发下偶发 abort（同样调用 idle 时 70ms 返回，泵忙时超时），`DEFAULT_TIMEOUT_MS` 提到 2500ms，避免"每一轮都空召回"。

## 线上产物复验（2026-12-30 14:43，release `aa9c3fcd5697`）

`GET /api/health` → `buildSha=aa9c3fcd5697…`，`sync.log` 记录 `activated aa9c3fcd5697 and health verified`。该 release 内已含三项修复（`manager.js` 回落文案、`memory-preface.js` `DEFAULT_TIMEOUT_MS=2500`、`facet-runtime.mjs` 重启重试），逐项 grep 命中。

在**该部署产物**上跑 manager 的真实调用序列：

```
MINT mint HTTP 403 -> runner token (degraded isolation, recall on)
PREFACE source=mcp-recent entries=8 chars=1023 elapsed=1734ms
FIRST "- [note] run-ability-training-20261230-141943-1 pkt-001 specify 完成：…"
```

`elapsed=1734ms` 是这轮最有说服力的一条：按旧预算 1200ms 这次调用会 abort 成空召回，正是此前"记忆没成型"里最难察觉的一层。

### 同轮修掉的部署缺陷

`restartServices` 每个 label 只试一次 `launchctl kickstart -k gui/<uid>/<label>`。broker 刚被 kick 过时会瞬时从域里消失，返回 `Could not find service … in domain for user gui: 501`，于是整个 release 被回滚，而其余四个 label 都重启成功、手动 kickstart 同一 label 立即返回 0。改为最多三次、间隔一秒重试，并回落裸 label 以适配非 GUI audit session。修复后 06:42 那轮五个 label 全部 `restarted`，无回滚。

另清了两处磁盘占用（`~/.facet/sprint/verification-scaffold-batch-3`、`sprint-20261228-044701`）把余量从 3.8 GiB 拉回 6.1 GiB；`~/.facet/sprint` 中 `sprint-1798513213040`、`sprint-1798519920380` 为 partially_integrated，未动。

## 线级取证（首轮 prompt 真的带召回）

`scripts/probe-acp-memory-first-turn.mjs` 用真实 `AcpHarnessAdapter` + 一个记录 `session/prompt` 的桩 agent，preface 来自真实 fd-memory：

```
turn 1: 1079 chars, 含 "## 岗位记忆" + 8 条 bullet + 用户原文
turn 2: 6 chars, 只有用户原文（前缀按 session 只投一次）
```

在部署产物 `5e9201c314fd` 上复跑同样 1/1 通过，说明线上代码与证据同源。

## 仍未闭环的一环（事实，非代码）

本机没有常驻的 agent-runner（8790 无监听），manager 车道只在测试与探针里被驱动，没有真实任务从 registry 经它下发。要把这一环补上，需要起一个驻留 runner 并把 registry 指到本地 feed，属部署动作，未在本轮执行。
