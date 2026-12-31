# Design：执行面重构 P0+P1

## 0. 一句话

把「一个 agent = 一个进程 + 一个端口 + 一个家目录 + 一份烘进镜像的依赖 + 静态绑死」改成：
**能力是声明式、带 digest 的制品；会话是可调度单元；harness 是常驻可复用的执行槽位；镜像是按 harness 拆分的薄运行时**。
本 change 落前两刀：镜像拆薄（P0）+ 会话级能力挂载（P1）。调度层与 OS 级沙箱另立 change。

## 1. 目标分层（本 change 只动执行平面与能力制品）

```
接入平面 Gateway / Session Broker（已有 A2A 入口）
        │
        ▼
调度平面 Scheduler / Lease（P2，另立 change）
        │ lease{host, endpoint, slot, ttl, ability_digest}
        ▼
执行平面 Harness Worker（本 change：P0 镜像、P1 Overlay Loader）
        │ 常驻 ACP 进程 → 会话（session = ACP session + cwd 视图）
        ▼
能力制品 Ability Manifest（本 change：按 digest 取内容，会话边界挂载）
```

### 四条契约（本 change 落地前两条的执行侧，后两条留接口）

| 契约 | 本 change 做什么 |
|---|---|
| C1 Ability Manifest | 读取并校验 digest：`{id, version, digest, harnessCompat[], skills[{name,digest}], context{}, mcp[], memoryNamespace, modelPolicy}` |
| C3 Session-Host API | `open(session, ability_digest, tenant)` / `turn` / `close`；**同进程不重启可换 ability**（本 change 的 A1 判据） |
| C2 Lease API | 只留出 `session_id → slot` 的接口点，不实现调度器（P2） |
| C4 Sandbox Profile | 只读 overlay 先落实；OS 级隔离留 P3 |

## 2. P0：镜像拆薄

| 镜像 | 内容 | 压缩预算 |
|---|---|---|
| `base-runtime` | debian slim + node + 平台最小客户端 | ≤ 200MB |
| `runtime-acp-claude-code` | base + `@zed-industries/claude-code-acp` + `@anthropic-ai/claude-agent-sdk`（**不带** `@google`/`@qwen-code`/`@oven`） | ≤ 450MB |
| `runtime-acp-opencode` | base + opencode（**只留一个平台二进制**） | ≤ 350MB |
| `runtime-dsh` | base + dsh 树（prune 后） | ≤ 550MB |
| `tool-browser` | browser-mcp + **单份** Chromium（`--headless=new`，删 `chromium_headless_shell`） | ≤ 450MB |
| `tool-doc-parse` | pdfjs / pdf-parse / tesseract.js-core / sherpa-onnx | ≤ 250MB |
| `platform-api` | `/app` 服务端（不含 harness、不含 playwright） | ≤ 350MB |

规则：
- **能力包永远不进镜像**；
- **工具按需挂**（browser / doc-parse 不再进 worker 基础镜像）；
- CI `image-build-check` 记录每个产物的压缩体积并跑 `scripts/image-size-budget.mjs`，超阈 fail（防回涨）。
- 兼容：现有 `zhiyantai-platform` 单镜像构建与部署清单在过渡期保留；新的 worker 镜像按 harness 独立 tag（`sha-<7>` + `-harness` 后缀），由 fd-infra 逐步切换。

## 3. P1：会话级能力挂载（Overlay Loader）

现状：
- `compose-acp.js#materializeAcpWorkspace` 在 cold-start 把 skills 写进 `/data/ws/<key>/.claude/skills`，写作 `.facet-skills.json` / `.facet-context-surface.json`；
- `acp.js` 一个进程内 `#sessions`（context → {acpSessionId, model}），`session/new {cwd}` 懒建；cwd = spawnSpec.cwd（key 级 home）；
- `manager.js` 每个 entry 一个子进程 + 一个端口。

目标：
- 新增 `agent-runner/session-workspace.js`（Overlay Loader）：
  - `openSessionWorkspace({sessionId, ability, cacheDir}) → {cwd, skillsDigest, dispose}`
  - 目录：`/data/sessions/<session_id>/`（`skills/` 只读硬链到内容寻址缓存 `exports/<name>@<digest>/`，`CLAUDE.md` 合成，`.mcp.json` 由 manifest 生成，`.facet-skills.json` 写 `[{name, digest}]`）
  - `dispose()`：只删本会话目录，不碰共享缓存
- `acp.js`：`#ensureSession(sessionId, cwdOverride)` 已有 cwd override 入口，接上 Overlay Loader；`session/new` 用会话级 cwd；同一进程内不同 session 不同 ability 并存。
- `manager.js`：不再在 spawn 时把 skills 物化进 `<key>` home（新开关 `AGENT_RUNNER_SESSION_ABILITY=1` 默认关，先只走 ACP 车道；旧路径保留做回退）。
- 落盘证据：`/data/sessions/<sid>/.facet-skills.json` 的 digest 与 `.facet-context-surface.json` 的 `landed` 状态。

## 4. 与最强现有做法的对比与取舍

- frontier：E2B / Modal Sandboxes / Claude Code sandboxes 把「镜像」「挂载的工件」「会话」分开；会话在共享运行时上复用，工件按 digest 挂载。
- 为什么不是最小改法（只删几个依赖把镜像做小）：不解决执行单元 1:1 绑死与能力写死；下次多一个 harness 又要重烘镜像。
- 为什么不在本 change 里直接做调度器：调度要先有「会话级挂载」这个基础单元，且调度涉及配额/重排/多租户隔离，需独立 change 的证据门。

## 5. 反目标（做错就判失败）

- 不能把「拆镜像」做成「把同样的依赖换个地方装」：每个 worker 镜像里出现其它 harness 的 SDK/二进制即判失败；
- 不能只在文档/单测里「同 pid 两会话」：必须在真实 ACP 适配器上跑出同 pid 两会话（fake agent 不算最终证据，只做回归）；
- 不能破坏旧布局：开关关闭时 `/data/<key>` 行为逐字节兼容；
- 不能静默降级：拿不到 ability 内容或 digest 不匹配必须显式报错，不能回落成空 skills 的「成功」。

## 6. 回滚

- 镜像拆分：fd-infra 清单回滚到 `zhiyantai-platform:sha-4234364`（或回滚点）；
- 会话级挂载：`AGENT_RUNNER_SESSION_ABILITY=0` 即回旧路径（cold-start 物化 `<key>/.claude/skills`）。
