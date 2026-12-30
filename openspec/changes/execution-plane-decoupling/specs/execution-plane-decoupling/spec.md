# execution-plane-decoupling Specification

## Purpose

万星运行时执行面的前两刀重构（`us-wxr-exec-plane-decouple`）：运行时镜像按 harness 拆薄并有体积预算闸门（P0）；能力（skills/上下文/工具声明）按 digest 在会话边界挂到已在运转的 ACP 进程上，同一进程不重启即可服务挂不同 ability 的多个会话（P1）。

## ADDED Requirements

### Requirement: 同一常驻 ACP 进程内多会话各挂各的 ability

在 `AGENT_RUNNER_SESSION_ABILITY=1` 时，ACP 会话打开时 MUST 由 Overlay Loader 在会话级目录 `/data/sessions/<session_id>/` 组装该会话的 ability（skills 只读硬链自内容寻址缓存、`.facet-skills.json` 写 `{name,digest}`、`.mcp.json` 由 manifest 生成、`CLAUDE.md` 合成），并以该会话 cwd 调 `session/new`。同一 ACP 适配器进程（pid 不变）内先后打开挂 `ability digest A` 与 `ability digest B` 的两个会话时，两会话 MUST 各自看到对应 skills 且 digest 匹配；digest 不匹配或内容缺失 MUST 显式报错而非回落空 skills。会话关闭后 MUST 清理会话目录且保留共享缓存。开关关闭时 MUST 逐字节保持旧路径（cold-start 物化 `<key>/.claude/skills`）。

#### Scenario: A1 同 pid 两个会话挂两个 ability digest

- **WHEN** 在同一个常驻 ACP 适配器进程内依次 `open(session-1, digestA)` 与 `open(session-2, digestB)` 并各跑一个 turn
- **THEN** 进程 pid 两次相同；`/data/sessions/session-1/.facet-skills.json` 与 `/data/sessions/session-2/.facet-skills.json` 分别匹配 digestA / digestB，各自落盘的 SKILL.md 内容对应；`.facet-context-surface.json` skills 段 `status:"landed"`；关闭后两会话目录被清理、缓存仍在

### Requirement: 运行时镜像按 harness 拆薄并受体积预算约束

镜像构建 MUST 产出彼此独立的 `base-runtime`、`runtime-acp-claude-code`、`runtime-acp-opencode`、`runtime-dsh`、`tool-browser`、`tool-doc-parse`、`platform-api`；每个 harness 运行时镜像 MUST 只含本 harness 的依赖（不含其它 harness SDK、不含 Playwright/Chromium、不含 OCR/ASR 依赖）；`tool-browser` MUST 只含单份 Chromium。`scripts/image-size-budget.mjs` MUST 对照预算表（base ≤200MB、claude-code ≤450MB、opencode ≤350MB、dsh ≤550MB、browser ≤450MB、doc-parse ≤250MB、platform-api ≤350MB）判定，超阈或缺读数 MUST 非零退出并点名。

#### Scenario: A2 镜像拆薄与体积预算闸门

- **WHEN** 构建 harness 运行时镜像并运行体积预算闸门
- **THEN** 每个镜像压缩体积不超过对应预算；claude-code 运行时镜像内不含 `@google`/`@qwen-code`/`@oven`、不含 `ms-playwright`、不含 `tesseract.js-core`；闸门对超阈与缺读数均非零退出
