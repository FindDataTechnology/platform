# Spike 结果（2026-12-20 14:26–14:35，用户拍板「开」后实测）

本机状态：Doubao.app 2.41.12，Profile 3 "Briage Data"，账号 4149969592530720（与 ACP CLI 同账号）。
桌面端 CDP 端口 127.0.0.1:9225；桥原型 `/tmp/acp-cdp-bridge-spike/acp-cdp-bridge.mjs`（+ `/tmp/acp-cdp-bridge-spike/test-bridge.mjs`）。

## 1. 重启开 CDP（一次成功，中途有惊无险）

- 14:26:41 起 `doubao --platform doubao cdp launch --yes --json`（第 1 次）：osascript quit 后 5s 未退 → `pkill -TERM` 后 10s 内仍未退 → 报
  `doubao: Doubao did not quit after SIGTERM. Quit it manually, then run "doubao cdp launch" again.`（rc=1）。
- 约 14:27:10 第 2 次 `cdp launch` 时旧实例已退出（SIGTERM 延迟生效），`open -a /Applications/Doubao.app --args --remote-debugging-port=9225` 拉起 → 返回
  `{"app":"doubao","available":true,"endpoint":"http://127.0.0.1:9225","browser":"Chrome/147.0.7727.149","protocolVersion":"1.3","launched":true,"restarted":true}`。
- 新进程：`/Applications/Doubao.app/Contents/MacOS/Doubao --remote-debugging-port=9225`（pid 11366），9225 监听（pid 11399）。
- 重启期间：tide 泵（tide-launch.sh pid 32784，ppid 1）与其 18 个 tide-slot-worker 存活未受影响；心跳 `pump.heartbeat` 14:27:43 更新后到 14:29 仍年龄 ~100s（长 drive 拍内，属正常间隙）。
- 旁证：先前的 detached 编排脚本 `/tmp/acp-cdp-spike.sh`（pid 10705）在 CDP 拉起成功后、继续下一步之前消失（重启窗口被杀），后 4 个探针改为前台手动跑。
- 备注入档：原先 12:00 起 `task.settled reason=ok` = 0；重启开机后 **CDP 通道不受 429 影响**（见下）。

## 2. 探针（全部 rc=0，无 429）

| # | 命令（要点） | 结果 | 耗时 |
|---|---|---|---|
| A | `doubao sessions create --wait --timeout 90 --json "只回四个字：桌面通了"` | status=completed，reply.text=`桌面通了`，conversationId 38461202327649026 | 7s |
| B | `doubao sessions create --workspace /tmp/acp-cdp-spike-wt --runtime local --permission FullAccess --wait --json "看一下当前工作目录里有什么文件…"` | completed，reply=「当前工作目录 `/tmp/acp-cdp-spike-wt` 只有 README.txt 一个文件（17 字节）」，context.runtime=local，workspace=/tmp/acp-cdp-spike-wt | 8s |
| C | 同上 workspace，`"请用本地工具在当前工作目录创建 hello.txt，内容为 123，然后运行 wc -c hello.txt 并把输出告诉我"` | completed，reply 报 `3 hello.txt`；磁盘上 `/tmp/acp-cdp-spike-wt/hello.txt` 实存 3 字节内容 `123` → **桌面端 agent 真能写文件 + 跑命令** | 15s |
| D | `FACET_ACP_BIN=/tmp/acp-cdp-bridge-spike/acp-cdp-bridge.mjs facet chat --harness acp --json --work /tmp/acp-cdp-spike-wt --prompt "回答两个字：收到"` | `{"ok":true,"text":"收到","stopReason":"end_turn","harness":"acp","sessionId":"facet-acp-mxvgtl4x-bt7hig","elapsedMs":4595}` | 5s |
| E | 同上但 `--harness doubao --model "DeepSeek V4.1 Flash"`（tide 的真实形状） | `{"ok":true,"text":"好的","stopReason":"end_turn","harness":"doubao","model":"DeepSeek V4.1 Flash","elapsedMs":5684}` | 6s |
| F | 并发 2 条：`"只回答一个字：甲"` / `"只回答一个字：乙"` 同时起 | 两条都 completed、分别回 `甲`/`乙`（conversationId 38461316681978370 / 38461299493162242），总 6s | 6s |

## 3. 桥原型（`/tmp/acp-cdp-bridge-spike/acp-cdp-bridge.mjs`，~170 行）

- 逐行 JSON-RPC 2.0 ACP stdio agent：`initialize` → `{protocolVersion:1, agentCapabilities:{loadSession:false}, authMethods:[]}`；
  `session/new` → `{sessionId: randomUUID}` 记 cwd；`session/set_config_option` → `{}`；
  `session/prompt` → 拼 text → spawn `doubao sessions create --workspace <cwd> --runtime local --permission FullAccess --wait --timeout <T> --json -- <text>`
  → 解析 stdout JSON 的 `reply.text` → 发 `session/update{agent_message_chunk, content:{type:"text",text}}` → `{stopReason:"end_turn"}`；
  `session/cancel` → kill 子进程 → `{stopReason:"cancelled"}`；未知方法 → `-32601`；
  `TIDE_ACP_CDP_TRANSPORT=fake` + `TIDE_ACP_CDP_FAKE_REPLY` 供单测（`node --test`，4/4 绿：initialize loadSession=false / prompt 回 chunk+end_turn / 未知方法 -32601 / cancel→cancelled）。
- 坑：`doubao sessions create --json` 的 stdout 是**多行 pretty JSON**（不是一行 JSON），解析要 `JSON.parse(out.trim())` 整段，别取最后一行。
- 坑：`--wait` 时 message 要放 `--` 之后（Literal text 契约）。

## 4. 结论

- **桌面端通道可用、无 429**，可以当 ACP harness（`FACET_ACP_BIN`）接进 `facet chat`；`--harness doubao --model …` 形状也跑通（探针 E）。
- 下一步（另 change / 或本 change 追加卡）：tide 侧接线 —— `tide-run-backlog.mjs` 的 facetChatRunner 在 `taskHarness.harness === "doubao"` 且泵 env `TIDE_DOUBAO_CDP_BRIDGE` 存在时给子进程 `env.FACET_ACP_BIN = <bridge>`（只给 doubao harness，不碰 claude 降档）；`tide-launch.sh` 里导出该 env；泵重启生效。并发上探到 2 并行 OK，18 槽并发需再压测确认。