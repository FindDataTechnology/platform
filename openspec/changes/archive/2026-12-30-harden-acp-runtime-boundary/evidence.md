# 可见面证据 · harden-acp-runtime-boundary

记录时间：2026-12-30 13:20–13:35（Asia/Shanghai）

## 1. 合入与部署（任务 5.1）

- 分支 `feat/acp-runtime-memory-closure` rebase 到内部主干 `gitee/main cf1aee5138`（我改的 7 个代码文件在该区间未变动，rebase 无冲突）。
- 推送：`feat/acp-runtime-memory-closure` 新分支 + `cf1aee5138..dad87f3a75 -> main`（远端 pre-receive 钩子 `check-committed-tree`、`check-no-workspace-absolute` 均 OK）。
- 本机 runtime 自动跟随：`state.json` `pendingSha=dad87f3a75…` → `activeSha=dad87f3a75…`，`lastError=null`。
- `/api/health` 返回 `{"ok":true,"service":"facet","buildSha":"dad87f3a752ae6f21bbe9d3d8d3501da7d5dd24d","builtAt":"2026-12-30T05:26:38.688Z"}` —— `expectBuildSha` 校验通过。

部署产物核对（`~/.facet/runtime/releases/dad87f3a…/`）：`lib/runtime-sandbox.js` 含 `writeDenies`（6 处）、两份 change 目录与新增模块均在包内。

## 2. 部署产物上的真实边界探针

`node scripts/probe-acp-boundary-closure.mjs`（在 release 目录、真实 `sandbox-exec`）：

- `pass us-collab-runtime-enforcement-closure.ac-runtime-boundary-write-denies` —— `settings.json`、`config.toml`、`~/Doubao`、`$HOME` 全部 `Operation not permitted`；cwd 与 tmp 通过。
- `pass us-collab-runtime-enforcement-closure.ac-runtime-boundary-chat-default` —— chat 车道默认套沙箱的接线断言成立。
- `pass us-collab-capability-runtime.ac-context-landing-refuses-bare` —— 无落位即拒绝。

`3/3 scenarios pass`

## 2b. chat 车道沙箱的真实包裹（2026-12-30 补测）

先前用 `ps` 找不到 `sandbox-exec` 进程，据此怀疑 chat 车道没套沙箱——**该怀疑已被证伪**。用 `FACET_ACP_BIN` 指向一个会自报环境的伪 ACP agent 后：

- 伪 agent 正常被拉起（`ACP initialize failed: ACP agent exited (code 3…` 是脚本主动 exit 3）。
- 脚本内部执行 `/bin/ps` 得到 **`Operation not permitted`** —— 该进程确实运行在 `sandbox-exec` 策略内（`ps` 需要读取其他进程信息，被策略拒绝）。

配合 `openAcpSession` 返回的 `sandboxEnforcement`（`backend: darwin:sandbox-exec`、`writeRoots` 运行态白名单、`writeDenies` 20 项敏感路径）可确认：**chat 的 ACP 车道默认边界真实作用于 agent 子进程**。`ps` 看不到 wrap 层是观察方法的局限，不是能力缺失。

## 3. 真实 ACP 会话（任务 5.2 · 部分）

`facet chat --harness claude-code --prompt … --json`：

- 真实发现并拉起 `/opt/homebrew/bin/claude-agent-acp`（local catalog `claude-code`），provider `agent-login`（不触达平台凭证），握手完成、`session/prompt` 已送达 agent。
- 回合未完成：agent 侧返回 `API Error: 502 Upstream service temporarily unavailable`（推理网关 `127.0.0.1:15721`；该网关 `/health` 为 `healthy`，属上游瞬态）。
- 结论：**进程层、握手层、prompt 投递层均已实证**；正文回合受上游 502 阻塞，故 5.2 保持未勾。

## 3b. doubao harness 真会话（2026-12-30 补测，成功一次）

`facet chat --harness doubao --prompt "只回复四个字：豆包通了" --json` 真实跑通：

```
{"ok":true,"text":"豆包通了","stopReason":"end_turn","harness":"doubao",
 "sessionId":"facet-acp-my9pl45h-dz2ua7","elapsedMs":32547}
```

agent 为 `~/.local/share/doubao-native/node_modules/.bin/doubao acp serve -y -C <cwd> --model DeepSeek V4.1 Flash --effort max`，MCP 挂 `facet-core` 四个控制工具（coordinator 模式）。**先前"本机没有 doubao ACP 二进制"的判断是 PATH 造成的误判**：catalog 走的是 `~/.local/share/doubao-native/...`，不经 `/opt/homebrew/bin`。

后续重复调用出现 `ACP initialize failed: ACP initialize timed out after 30000ms`（含 `FACET_SANDBOX_DEFAULT=off` 对照也超时，故与沙箱无关）。观察到的并发背景：`facet work up --interval-ms 15000` 的 steward 循环持续起 doubao 会话，另有 legal-review 等任务同时占用 doubao CLI；`doubao acp serve` 属单例式服务，多会话并发时 initialize 排队超过 30s 硬超时。这是容量的真实缺陷，记录待修（方向：initialize 超时按并发退让/会话复用，而不是一律 30s 硬切）。

## 4. 仍未勾

- 5.2 真实会话完整跑通一轮（阻塞：上游推理 502）。
- 5.3 真实 doubao 部署在 fail-closed 下返回 `CONTEXT_LANDING_UNSUPPORTED` 可见面文案（需一个真实 pack 驱动的 doubao 部署场景；断言本身已由探针覆盖）。

## 5.3 落位矩阵（2026-12-30 15:0x，`scripts/probe-context-landing.mjs` 5/5）

同一份 descriptor（persona + 一个 skill）跑真实 `materializeAcpWorkspace`：

| harness | 结果 |
|---|---|
| claude-code | `landed`，`unmapped=[]` |
| codex | `landed`，`unmapped=[]` |
| doubao | `CONTEXT_LANDING_UNSUPPORTED: harness 'doubao' has no native spot for persona, skills; … Set FACET_CONTEXT_LANDING=degrade …` |
| kimi | 同上（`missing=["persona","skills"]`） |
| doubao + `FACET_CONTEXT_LANDING=degrade` | `degraded`，不抛 |

改动前 doubao/kimi 是静默落空：部署成功、agent 却读不到声明的 persona 与 skills。现在的拒绝文案同时给出 harness、缺失部分与开关，属于可操作的失败而不是一行无信息异常。
