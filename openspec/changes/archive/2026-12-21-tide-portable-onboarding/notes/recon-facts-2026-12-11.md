# 跨 harness 可移植上岗——实测事实输入（2026-12-11，主理人取证）

> 用户需求原文：「任何一个人用任何一个 AI harness 装载 tide 后，系统就能很好的工作」。
> 本文件是**输入材料**（可复跑测量），撰写权属 tide 提案岗。

## 1. 今天的装配面（实测）

- `facet install` 支持 **13 个 harness target**（`SKILLS_SUBDIR` in `facet/cli/facet.js:1348`）：
  claude-code / cursor / zcode / codex / gemini-cli / workbuddy / qwen / opencode / qoder / trae / pi / openclaw / hermes。
  每个 target 有各自的 user-level skills 目录与 MCP config 形状（`MCP_TARGETS` :1415，5+ 种 entry 形状：`{type,url}` / `{url}` / `{httpUrl}` …）。
- `facet doctor` 已实现且信息完备（本机实测）：node/harness 发现（13 个）/provider/两把键/磁盘/台账——但它是 **CLI 命令，不是技能**，装完 pack 的 AI 不会自动跑它。

## 2. tide-guide pack 今天交付什么

`packs/tide-guide/manifest.json`：5 个技能（tide-dispatch / tide-status / tide-ask / tide-merge / tide-pack-change），无 persona、无 MCP 引用、i18n 有 en。

**每个技能的 frontmatter**（5 份一致）：
```yaml
name: tide-*
description: ...
allowed-tools: Bash(tide:*), Bash(facet:*)   # ← Claude-Code 方言
license: MIT
metadata: {author, version}
```

## 3. 观察到的四个缺口（全部可复现验证）

### G1 技能假设 `tide` CLI 已存在，但没有任何东西保证它存在
全部 5 个技能正文直接写 `tide dispatch ...`、`tide status`，`allowed-tools` 也钉 `Bash(tide:*)`。
新用户在一个干净 harness 里装 tide-guide：**技能会出现，但 `tide` 命令不在 PATH 上**（tide 随 `@finddatatechnology/facet` npm 包分发，装 CLI 是 pack 安装之外的另一个动作）。
README（人读面）也没写「先装 CLI」的机器可读引导。复现：任何未装 facet CLI 的机器 `which tide` → 空。

### G2 没有「装完自检并适配」的技能
`facet doctor` 输出已经能回答「这台机器缺什么」（含 5 条下一步建议），但没有任何技能命令 AI 在装完 pack 后先跑它、按结果降级。
对照：ACP 会话族（claude-code 等）有 Bash 工具能跑 doctor；**纯聊天型 harness 没有 Bash**，却也会收到同样的 5 个 `Bash(tide:*)` 技能——没有可用路径说明。

### G3 worker harness 的凭证前提未声明
`tide dispatch` 默认派给 ACP worker（doubao/claude …），需要该 agent 的凭证与运行时。新用户的 harness 很可能一个 ACP agent 都没配——技能里只写了 `--harness doubao|claude`，没写「一个都没有时怎么办」（如：用 `--no-role` 的裸 worker？先 `facet harness list` 判断？）。`facet doctor` 会报这个，但同样没有技能接。

### G4 技能形态只有一种（Bash 技能），没有按 harness 能力分档
13 个 target 的能力面不一致：claude-code/cursor 等有 Bash；纯聊天 harness 只有 MCP 工具面（facet 有 MCP server `facet-*`，tide 的读面 `/api/tide/*` 在网关后）。**同一份技能文本在两类 harness 上只有一类真能用**——缺「无 Bash 的降级路径」（MCP 工具调用 / 提示用户开 dashboard）。

## 4. 已有可复用件（不要重造）

- `facet doctor`（环境体检+下一步建议，已实现）；
- `facet harness list`（worker 清单）；
- MCP 面：`facet-mcp` / `facet-fleet-mcp` / `facet-ops-mcp` 等（14 server 有 1 个走 registry credentialRef）——无 Bash harness 的潜在通道；
- `facet install --json`（机器可读安装结果）；
- `packs/tide-guide/README.md`（人读 onboarding，≥60 行结构良好）。

## 5. 建议提案岗回答的问题（判读留给它）

1. 「装完就能工作」的最小判据是什么（比如：装 pack 后 AI 的第一个动作能成功完成是什么）？
2. 技能要不要分档（Bash 版 / MCP 版 / 提示版）？分档的判据源（harness 能力探测）在哪？
3. CLI 引导放哪：技能正文首段？manifest 新字段？install 输出？doctor 的技能化？
4. 跨 harness 的 frontmatter 方言（`allowed-tools` 等 Claude-Code 字段）在其它 harness 里被忽略时，技能的语义是否仍完整？
5. 「一个 ACP worker 都没有」时的降级：裸 lane？还是明确说「先配 worker」？

## 6. 复跑命令

```bash
grep -n "SKILLS_SUBDIR\|MCP_TARGETS" facet/cli/facet.js | head -4
ls packs/tide-guide/skills/*/SKILL.md
grep -n "allowed-tools" packs/tide-guide/skills/*/SKILL.md
node facet/cli/facet.js doctor            # 本机应显示 13 harness + 一切就绪
node facet/cli/facet.js harness list
```
