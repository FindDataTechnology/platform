# Design：ACP 运行时边界收窄与落位诚实化

## D1 写白名单：从"状态目录全放行"改为"运行态必需 + 显式 deny 配置与用户区"

现状 `compileSandboxPolicy` 把 `~/.claude`、`~/.codex`、`~/.config`、`~/.npm`、`~/Doubao`、`~/DoubaoWork`、`~/Library/**` 等一律加入 `writeRoots`。这些目录同时承载 harness 的会话日志（必须可写）和 harness 的配置/钩子（绝不能写）。

策略：**保留目录、按文件 deny**。

- 保留可写：`~/.claude/projects/`、`~/.claude/todos/`、`~/.claude/statsig/`、`~/.claude/shell-snapshots/`、`~/.codex/log/`、`~/.codex/sessions/`、`~/.cache`、`~/Library/Caches`、`~/.npm/_logs`。
- 显式 deny（无论父目录是否放行）：`~/.claude/settings.json`、`~/.claude/settings.local.json`、`~/.claude.json`、`~/.claude/hooks/**`、`~/.claude/skills/**`、`~/.codex/config.toml`、`~/.codex/AGENTS.md`、`~/.config/**`（整体）、`~/Doubao/**`、`~/DoubaoWork/**`、`~/.zshrc`、`~/.bashrc`、`~/.ssh/**`。
- SBPL 规则顺序：`(deny file-write*)` → `(allow file-write* (subpath ...))` → `(deny file-write* (literal|subpath ...))`。后写的规则优先，deny 在最后压住父目录的 allow。
- `writeRoots` 汇总仍回报给回执，但新增 `writeDenies`，让审计面能看到"放行了目录但挡了配置文件"。

## D2 chat 车道默认沙箱

`openAcpSession` 增加默认边界：调用方未传 `sandbox` 时，用 `{workspaceWrites:"task-cwd-only", hostWrites:"forbidden", secrets:"by-reference"}` 构造，除非 `FACET_SANDBOX_DEFAULT=off`。这样 `facet chat` 与 `facet work` 同一边界语义；`FACET_SANDBOX_OS=0` 仍只降级为 `policy-only` 并如实标注。

## D3 requireOsSandbox

`compileSandboxPolicy` 新增 `requireOsSandbox`（来自 `FACET_SANDBOX_REQUIRE=1`）：当平台无 `sandbox-exec` 或 `FACET_SANDBOX_OS=0` 时，不产出 `process-policy` 假象，而是抛 `SANDBOX_UNAVAILABLE`（含 platform/backend/cwd），由调用方 fail-closed。默认关闭，保持既有 CI（Linux）不红。

## D4 落位 fail-closed

`acpLandingFor` 返回 `{ personaFile, skillsDir, supported }`：`supported=false` 表示 catalog 显式声明该 harness 无原生落位（当前 doubao/kimi）。`materializeAcpWorkspace` 在有 persona/skills 声明且 `supported=false` 时：

- 默认抛 `CONTEXT_LANDING_UNSUPPORTED`（错误体带 harness / 缺失部分 / 可用降级开关），部署侧据此拒绝，不再"部署成功但裸跑"。
- `FACET_CONTEXT_LANDING=degrade` 时保留旧行为：写回执 `unmapped` + warn，并把 `enforcement.contextLanding="degraded"` 写进回执，供看板与审计识别。

## D5 回执诚实字段

`contextSurface` 回执与 `sandboxEnforcement` 摘要补齐：`reads: "unrestricted"`、`network: "declared-allowlist-audit-only"`（已有）、`writeDenies`、`osSandboxRequired`。目的是让"沙箱挡了什么、没挡什么"在可见面一眼可读，而不是靠读源码。

## 风险与回滚

- 收窄白名单可能让某些 harness 在首次运行时因写配置失败而报错：已用"目录放行 + 文件 deny"避开，并保留 `FACET_SANDBOX_OS=0` 与 `FACET_SANDBOX_STRICT=0` 两个显式降级口。
- 落位 fail-closed 会让现有 doubao 部署失败：这是预期行为（它们本来就是裸的），但提供 `FACET_CONTEXT_LANDING=degrade` 一键回到旧行为。
- 回滚：单文件级回退 `lib/runtime-sandbox.js` / `agent-runner/compose-acp.js` 即可，无数据迁移。
