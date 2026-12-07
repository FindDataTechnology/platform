# Design

## Context

runner 已有与 harness 无关的执行链：descriptor 声明 harness 名 → `registry.js` 按 allowlist 建 adapter → ACP adapter（`acp.js`）经 stdio JSON-RPC 驱动子进程 → `compose-acp.js` 按 catalog layout 物化工作区（persona 管理块进 `CLAUDE.md`、技能进 `.claude/skills/`、模块按 `moduleTarget` 落位）。claude-code 是唯一验证过的 ACP harness；cursor 走独立 adapter。catalog 里 11 家只有 install 面。在途 change 已定：声明不托管必须结构化拒绝（`honor-declared-execution-harness`）、ACP 成员工具面/归属对等（`give-acp-members-*`）、工作区保全（`preserve-acp-workspace-agent-writes`）。

约束：
- `harness-catalog.json` 是唯一真源，五处消费者 pin 它并有防漂移测试；任何第二落位表都会被既有不变量抓住。
- `compose-acp.js` 的 claude-code layout 分支目前把 `.claude/skills`、`CLAUDE.md` 路径写死在函数体里——泛化时必须不破坏已验证的 claude-code 行为（管理块、`.facet-skills.json` 台账、旧形迁移）。
- rig（`verify-harness-matrix.mjs`）的 HEADLESS 表已有 codex/gemini 的 CLI turn 参数——那是 install+MCP 面的验证通道；执行面验证走 `probe-harness-adapter-live.mjs` 的 ACP 通道，两条通道都要出 evidence。
- 三家 ACP 适配器的启动命令来自官方目录（`codex-acp` adapter / `gemini --acp` / hermes 按其适配器形态），部署时经 `AGENT_RUNNER_ACP_COMMANDS` 注入；本仓不含真实命令值。

## Goals / Non-Goals

**Goals**
- catalog 第一批：官方目录维护的 8 家（codex、gemini-cli、hermes、opencode、openclaw、pi、qoder、qwen）补 execute 段；新增 kimi（官方 `kimi acp`）与 doubao（`@bytedance/doubao-cli` 有 ACP agent 能力但原有 catalog 无此条目）条目；能力位按各家适配器实况如实声明。
- catalog 第二批（社区适配器，质量待验）：zcode（`zcode-acp` ★113 活跃）、trae、workbuddy——rig 真跑通过才登记 execute，否则如实留 blocker。
- 物化泛化：layout 实现消费 catalog `install` 落位声明（`AGENTS.md`/`GEMINI.md`/commands 目录），claude-code 行为逐字节不变（现测试锁住）。
- 执行面 evidence：逐家 rig 真跑（ACP 通道 turn 调 facet MCP + 双读数），写回 catalog `verified.execute`。
- 托管集合判定收紧为三件套齐备（catalog + allowlist + layout 实现），不变量测试锁住。

**Non-Goals**
- 不实现 CLI passthrough 通道（若某家 ACP 适配器最终不可用，转 passthrough 另立 change）。
- 不做 persona 保真契约新条款、不改 pack manifest、不动凭据通道（`acpCredentialEnv`/`acpSecretsRefusal` 原样）。

## Decisions

**D1 — layout 泛化方向：catalog 驱动，不建 layout 子类。** 现有 `moduleTarget(harness, kind)` 已把落位声明放进 catalog install 面（codex 的 `AGENTS.md`/`~/.codex/prompts`、gemini 的 `GEMINI.md`/`~/.gemini/commands` 都已登记）。物化层改为：persona 文件 = catalog `instructionsFile`（re-root 到 workspace），skills/commands 目录同理；claude-code 分支成为「catalog 声明的第一个实例」而非特判。备选是每 harness 一个 layout 类——拒绝，因为落位差异恰好就是 catalog 已经声明的字段，再加一层抽象是重复真源。

**D2 — skills 目录差异进 catalog 而非 layout 名。** codex/gemini 的技能目录与 claude-code 不同（install 面已声明 `skillsDir`）；`.facet-skills.json` 台账机制照搬到各家 skills 根（路径来自 catalog），管理块/台账/旧形迁移三纪律不变。layout 字段仍保留——它表达「物化形状族」，供未来形状差异（非路径差异）扩展，本 change 内三家的 layout 都标 `claude-code` 同族（AGENTS.md 系），若 rig 真跑发现行为差异再分族，不预设。

**D3 — 能力位声明从 rig 取证。** `perSessionPersona=false` 的 harness（codex/gemini/kimi）上 persona 走物化通道（AGENTS.md/GEMINI.md），`liveModelSwitch` 按适配器 `session/set_config_option` 支持度如实填；两家适配器若不支持某能力，登记为 false 并让既有结构化错误说话。advisory/消费者登记沿用 `honor-declared-execution-harness` 的 `CAPABILITY_CONSUMERS` 机制，新增能力键必须登记。

**D4 — kimi 先核 install 面。** Kimi CLI 的 skills/MCP 目录若可从其公开文档核实则入 catalog（install=unverified 待 rig），install 面核实不了就只加 execute 段并在 proposal 范围内注明；不为凑数虚报 install 面。

**D5 — 验证次序。** 先物化层单测（现测试套扩三家 fixture）→ probe 脚本加三家通道（本机 rig，可跑则跑）→ 生产 allowlist 加三行 → heartbeat 托管集合出现三家 → 部署一个声明 codex 的最小 pack 实证。每一步的证据落在 `evidence/harness-verification.json` 与 catalog `verified` 字段，纪律与 2026-12-02 claude-code 的 verified 记录一致。

## Risks / Trade-offs

- **三家 ACP 适配器的成熟度不一**：`gemini --acp` 与 `codex-acp` 是官方目录列出的适配器，但 remote/流式行为差异只能在 rig 真跑中暴露——rig 不可跑的项如实留 blocker，不虚报 verified。
- **物化泛化碰既有 claude-code 测试**：泛化先行、跑全量物化测试对照，任何 claude-code 行为漂移即回退该步（测试是安全网）。
- **生产 runner 的 allowlist 是部署仓 env**：代码合并不等于托管集合变宽；部署步骤（env 更新 + runner 重启 + heartbeat 核对）列入 tasks，不留在「已实现待发布」。

## Migration Plan

纯增量：catalog 加段、物化泛化（行为兼容）、allowlist 加行。无数据迁移、无契约变更、无回滚风险——回滚 = 撤 allowlist 行，托管集合自动收窄。

## Open Questions

- hermes 的 ACP 适配器形态（独立二进制 vs CLI 内建 flag）待 rig 阶段核实其公开文档后定 allowlist 值。
- kimi 是否够格进本 change（install 面可核性），实施首日判定，不够格则只落 codex/gemini/hermes。
