---
lane: deep
stories: [us-wxr-exec-plane-decouple]
domain: facet
---

# Proposal：执行面重构 P0+P1 —— 运行时镜像按 harness 拆薄，能力在会话边界挂到常驻 ACP 进程

## Why（推进哪条目标契约、哪个 milestone、为什么现在）

故事 `us-wxr-exec-plane-decouple`（v8 蓝图）。用户在 2026-12-31 直接否定了现状设计：执行层与调度层没有分开、没有模块化、把全部运行时塞进一个 5.6GB 镜像才上云。生产实测把这条批评落到了数字上：

- 单镜像 `zhiyantai-platform`：`docker images` 5.58GB，registry 压缩 1.16GB / 50 层，pod 内 rootfs 4.0GiB。拆开看 `/opt/dsh` 981MB、`/opt/browser-mcp` 692MB（**双** Chromium：401MB + 267MB）、`/opt/harness-acp` 557MB（带着 `@qwen-code` 171MB / `@google` 121MB / `@oven` 105MB）、`/opt/harness-acp-opencode` 307MB、`/app/node_modules` 873MB；同一批依赖在 4 棵树里重复。
- 这个单件已经在生产出事：cheap-5 上 `sha-4234364` 拉取 `rename ... layer-sha256:9cce6055b3dc` 失败 → `ErrImagePull` 38 分钟 → serving 侧 0 副本。
- 执行单元 1:1 绑死：`manager.js:478-519` 每个 registry entry 一个 harness 子进程 + 一个 HTTP 端口 + 一个 `/data` 家目录；`compose-acp.js` 在 cold-start 把 skills 物化进 `<key>/.claude/skills`，**进程起来后换不了能力**。`/proc` 实测：dsh 子进程 RSS 254MB，runner 120MB，每个 fleet-mcp 57MB；pod 限额 4Gi。
- 现状有一个被浪费的可复用点：`agent-runner/harness/acp.js:311` 的 `#sessions` Map 本就支持**单进程多会话**（`session/new {cwd}` 懒建），`@zed-industries/claude-code-acp@0.16.2` 的 `acp-agent.js` 也以 `this.sessions[sessionId]` 存每会话自己的 `query()`（每会话一个 claude 子进程，cwd 来自 `newSession`）。缺的只是「能力在 spawn 时写死」与「镜像把全部运行时烘死」。

世界级判据：
- frontier：前沿 agent 托管面（E2B / OpenAI Agents SDK sandbox / Claude Code sandboxes / Modal Sandboxes）都把「运行时镜像」「能力/工件」「会话调度」分开：镜像按运行时/工具分拆、能力是内容寻址挂载、会话是调度单位。
- gap：当前是「一个镜像装全部运行时 + 能力烘进家目录 + 一个 agent 一个进程一个端口」。
- lead_criterion：同一常驻 ACP 进程（同 pid）连续两个会话挂到不同 ability digest 且各自看到对应 skills；拆薄后的 harness 运行时镜像压缩体积在预算内且不含其它 harness / 浏览器 / OCR 依赖。

## 范围（本 change 只做 P0 + P1）

**P0 运行时镜像按 harness 拆薄**
- 拆镜像产物：`base-runtime`（OS + Node + 平台最小运行时）、`runtime-acp-claude-code`、`runtime-acp-opencode`、`runtime-dsh`、`tool-browser`（单份 Chromium）、`tool-doc-parse`；`platform-api` 不再携带任何 harness。
- harness 依赖只装自己用的：claude-code 运行时不再带 `@google`/`@qwen-code`/`@oven`；opencode 只留一个平台二进制。
- 体积预算闸门：`scripts/image-size-budget.mjs`（预算表 + 超阈非零退出）+ CI `image-build-check` 记录并卡口。

**P1 能力在会话边界挂到常驻 ACP 进程**
- 会话级 workspace：`/data/sessions/<session_id>/` 由 Overlay Loader 在 `open(session, ability_digest)` 时组装（skills 只读硬链/绑定 + `CLAUDE.md` + MCP 配置 + 凭据 env），`close()` 清理；不再往 `<key>/.claude/skills` 物化。
- `agent-runner/harness/acp.js`：`session/new {cwd}` 用会话级 cwd；同一进程内多会话各自挂不同 ability；进程 pid 不变。
- 保留 `once-at-spawn` 的旧路径为回退开关（env 关掉即回旧行为），逐字节兼容旧 `/data/<key>` 布局。
- 探针/单测：fake ACP agent 断言同 pid 两会话不同 digest 的 skills 落盘与 `.facet-context-surface.json`；`scripts/test-wanxing-runtime-stories.mjs` 增加 `us-wxr-exec-plane-decouple.A1/A2`。

## 不在本 change 范围

- 调度层（会话租约、按 harness 分类的 warm pool、配额/回压/重排）——另立 change `execution-plane-scheduler`（P2）。
- OS 级沙箱边界（bubblewrap / user-ns + seccomp / gVisor）——另立 change；本 change 保持既有 process-policy。
- 浏览器/文档解析 sidecar 的运行时编排实现（P0 只负责把它们从默认 worker 镜像里移出并构建镜像）。
- 不改 registry 的对外 API 契约（skills 读取路径不变）；不改 fd-memory。

## Stories

- `us-wxr-exec-plane-decouple`（wanxing-runtime.yaml v8）
  - A1：同一常驻 ACP 进程（同 pid）连续两会话挂不同 ability digest，各自看到对应 skills，pid 不变。
  - A2：拆薄后的 harness 运行时镜像压缩体积在预算内，且不含其它 harness / 浏览器 / OCR-ASR 依赖。
