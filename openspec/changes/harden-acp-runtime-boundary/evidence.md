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

## 3. 真实 ACP 会话（任务 5.2 · 部分）

`facet chat --harness claude-code --prompt … --json`：

- 真实发现并拉起 `/opt/homebrew/bin/claude-agent-acp`（local catalog `claude-code`），provider `agent-login`（不触达平台凭证），握手完成、`session/prompt` 已送达 agent。
- 回合未完成：agent 侧返回 `API Error: 502 Upstream service temporarily unavailable`（推理网关 `127.0.0.1:15721`；该网关 `/health` 为 `healthy`，属上游瞬态）。
- 结论：**进程层、握手层、prompt 投递层均已实证**；正文回合受上游 502 阻塞，故 5.2 保持未勾。

## 4. 仍未勾

- 5.2 真实会话完整跑通一轮（阻塞：上游推理 502）。
- 5.3 真实 doubao 部署在 fail-closed 下返回 `CONTEXT_LANDING_UNSUPPORTED` 可见面文案（需一个真实 pack 驱动的 doubao 部署场景；断言本身已由探针覆盖）。
