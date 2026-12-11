---
story: none
story_exempt_reason: "产品故事待主理人登记到 tide 蓝图（蓝图写入是人确认的唯一门）；本 change 先承接需求原文与 recon 实测缺口 G1-G4 + 复核新增 G5"
---

# Proposal

## Stories

无（`story: none`——理由见 frontmatter：蓝图写入权在人与主理人，本 change 先承接需求与实测缺口；关系登记由主理人补）

## Why

用户的原始诉求：「任何一个人用任何一个 AI harness 装载 tide 后，系统就能很好地工作」。

装配面已经在了：`facet install` 支持 13 个 harness target（`SKILLS_SUBDIR`，`facet/cli/facet.js:1348`），`facet connect` 会把第一方指南（facet-guide + tide-guide）落到目标 harness（`FIRST_PARTY_GUIDES`，`facet/cli/facet.js:1864`），`facet doctor` 也能回答本机缺什么（`facet/cli/facet.js:5251`）。**缺的是装配面与上岗面之间的最后一公里**——2026-12-11 的 recon（`notes/recon-facts-2026-12-11.md`）实测四个缺口，本次复核又发现第五个：

- **G1 技能假设 `tide` 在 PATH，但没有任何东西保证它**。五份技能正文直接写 `tide …`，`allowed-tools` 钉 `Bash(tide:*)`；`tide` 随 npm 包分发，装 CLI 是 pack 安装之外的另一个动作。干净机器上 `which tide` 为空，技能第一步就断。
- **G2 没有「装完自检」技能**。`facet doctor` 信息完备，但它是 CLI 命令、不是技能；装完 pack 的 AI 不会自动跑它、按结果降级。
- **G3 worker 前提未声明**。`tide dispatch` 的真实前提是角色包 + 执行线 + 模型键；技能只写 `--harness doubao|claude`，没写「一个 ACP agent 都没有时怎么办」。
- **G4 技能只有一种形态**。13 个 target 能力面不一致；同一份 `Bash(tide:*)` 文本在无 Bash 的 harness 上只有一类能用，缺「无 Bash 的降级路径」。
- **G5（本次复核新增）安装只落 `SKILL.md`，`references/` 不随安装**。`installFirstPartyPack` 只写 `SKILL.md`（`facet/cli/facet.js:1866-1882`），dist 快照也只拷 `SKILL.md`（`scripts/build-facet-cli.mjs:319-333`）；五份技能里 agent 才需要的 flag 全表、gate 枚举都在 `references/`，装到新机器上即缺。`packs/tide-guide/README.md` 自己已记录「`facet connect` 只写 SKILL.md、`--fix` 才补 references」——这是被文档承认、但从未被收口的缺口。

**为什么现在做**：`facet connect` 已把「装完就有一组技能」变成默认动作，用户会按「装完即用」期待；实测断点仍在第一跳（找不到 `tide`）。补的是已承诺形态与实际可用之间的差距，不是新造分发机制。

## What Changes

- **新增 `tide-onboard` 技能（tide-guide 第六份）**：装完第一站——入口三级探测（`tide` → `facet tide` → `npx @finddatatechnology/facet tide`）、`facet doctor` / `facet harness list` 体检、按 harness 能力分三档（命令档 / 工具档 / 对话档）给可行动的下一步；三档都不得空答案或假称执行。
- **五份既有技能加「第 0 步：入口自检」一行**：指向 `tide-onboard`，声明 `tide` 不在 PATH 时的等价前缀；`allowed-tools` 退为提示字段，正文语义在缺失时仍完整。
- **`facet connect` 输出加「下一步」块**：第一方指南落地后打印 `facet doctor` / `tide status`（或 `facet tide status`）/「跑一下 tide 自检」。**人读 prose；`facet install --json` 契约不变**。
- **`facet doctor` 加一行「tide 入口」**：`tide` 在 PATH → ✓；只有 `facet tide` → ! 咨询行（不改变退出码）；给缺失时的安装或替代命令。
- **第一方指南安装落整棵技能树**：`installFirstPartyPack` 与 dist 快照都补 `references/**`（以及声明的 `skill.files`），让「装完」等于「技能全文到位」。
- **machine gate**：`facet/cli/guides-alignment.test.mjs` 增断言（manifest ↔ skills 目录含新技能、版本对齐、每份技能有入口自检、`tide-onboard` 有三档表）；新增 `facet/cli/facet-onboarding.test.mjs` 测纯函数（三级别名、下一步文案、doctor 行、安装树含 references）。
- **修正 `tide-dispatch/references/dispatch-internals.md` 的 flag 缺省表**：`--harness` 缺省不是 `doubao`（`resolveHarness` 无显式值时回落内建 `dsh`，`facet/cli/harness-config.mjs:68-86`），`--facet-harness` 当前实现不读（全仓无 `arg("facet-harness")` 读取点）。文档按代码事实改，不猜。

## Capabilities

### New Capabilities

- `tide-portable-onboarding`: 任意 harness 装完 tide-guide 后的最小可工作判据、三档能力分级与降级路径、入口三级探测、装后自检技能、安装输出下一步、零 worker / 无角色包的诚实降级、安装落整棵技能树，以及 frontmatter 可移植子集。

### Modified Capabilities

- `tide-guide-human-surface`: 技能集合从四份扩展到六份（新增 `tide-onboard`），每份正文必须含入口/档位声明；安装副本同步判据覆盖整棵技能树（含 references）。

## Impact

- **代码**：`facet/cli/facet.js`（`installFirstPartyPack` 落整棵树；`connectRun` 下一步块；`doctorRun` tide 入口行；三个纯 helper 导出）；`scripts/build-facet-cli.mjs`（dist/guides 拷 references）；`packs/tide-guide/manifest.json`（新技能 + i18n.en + version 1.5.0 → 1.6.0）；`packs/tide-guide/README.md`。
- **技能**：`packs/tide-guide/skills/tide-onboard/`（新）；五份既有 `SKILL.md` 各加一行；`tide-dispatch/references/dispatch-internals.md` 的表修正。
- **测试**：`facet/cli/guides-alignment.test.mjs`、`facet/cli/facet-onboarding.test.mjs`（新）。
- **Non-goals**：不改 `tide` CLI 的 dispatch/status 语义；不发布 npm 包、不改发版流程；不新建 tide MCP 读面（工具档只承诺「查安装与市场」，本地台账由用户执行命令后贴回）；不把 `allowed-tools` 删掉（Claude Code 仍用它做权限门）。
- **跨簇依赖（本 change 不实现，交调度岗分流）**：
  - **角色包默认路径**：`scripts/tide-run-backlog.mjs:127-155` 把默认角色包钉在 `../fleet-packs/tide/tide-coding-roles`；npm 安装的 tide 没有这个 sibling，真派会被拒。`tide-onboard` 会如实说这条，但根治要 distribution change（角色包随包或可安装）。
  - **tide MCP 读面**：工具档无法直读本地台账；要真读，需要 facet 暴露 tide 只读 MCP（新能力，不在本簇）。
