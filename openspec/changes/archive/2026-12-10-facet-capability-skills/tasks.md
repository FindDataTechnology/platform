# Tasks

## 1. 第一方能力 pack

- [x] 1.1 `packs/facet-guide/manifest.json` + `packs/facet-guide/skills/use-facet/SKILL.md`：教"在任意 harness 里用 facet"——装市场包（`facet install`）、铸键连 MCP（`facet connect`）、按名选 harness（`facet harness`）、MCP 工具名；description 写清触发词。
- [x] 1.2 `packs/tide-guide/manifest.json` + `skills/use-tide/SKILL.md`：教"派一个 tide 波次并看进度"——`tide dispatch/status/list/show/ask`、gate 的 pass/fail/unknown 语义、ACP 会话轨迹位置。
- [x] 1.3 把 packs 目录加入 `facet` 包 `files`（随 CLI 发，离线可得）；确认 manifest 结构过 pack 校验（与市场 pack 同 schema）。

## 2. `facet connect` 接入能力包

- [x] 2.1 `connectRun`：铸键/MCP 之后，对第一方能力 pack 逐个调用既有 `install` 内核（`writeSkillSnapshot`+`writeModuleSnapshot`+可选 `writeMcpConfig`），target = 本次 harness；**不新增第二条安装路径**。
- [x] 2.2 `--no-guides` 跳过能力包；逐项报告（每包每 kind 的 status：written/skipped+reason）。
- [x] 2.3 不支持某 kind（catalog 无落点）→ 如实 skipped 带原因（复用 `writeModuleSnapshot` 既有 honesty 分支），不猜路径。

## 3. 卸载纪律

- [x] 3.1 确认能力包写入全部进 applied-ledger（含 packId）；`facet uninstall` 只撤这些字节（实测：uninstall facet-guide 删 use-facet、留 use-tide）。
- [x] 3.2 单测：uninstall/revert 只撤命名包、留另一包（`capability-guides.test.mjs` 4/4）。注：v1 能力包只写 skills（无 instructions/commands 块），故"CLAUDE.md 块外不变"这项由既有 `writeModuleSnapshot` 机制覆盖、本 change 未新增该 kind 写入；若后续能力包装 instructions，复用其既有受管块纪律。

## 4. 验收

- [x] 4.1 单测：`facet connect --target <t> --no-guides` 不写能力包（回归=旧行为）；不带 `--no-guides` 则能力 skill 落到 catalog `skillsDir`；不支持 kind 如实 skipped。
- [x] 4.2 真机：sandbox HOME 跑 `facet connect --key <stored> --target claude-code`——真 registry 验键 200（10 server）、`~/.claude/skills/use-facet|use-tide` 落位、ledger 落盘；`facet uninstall tide-guide` 只删 use-tide 留 use-facet。
- [x] 4.3 `openspec validate facet-capability-skills --strict` 通过。
- [x] 4.4 notes 记录：hooks 为第二阶段（形态与 zcode `hooks.events.<Event>` 坑），本 change 未实现；skill↔CLI 漂移的机检方案。

## 5. 收口

- [x] 5.1 notes 落风险：skill 引用命令的机检（`--help` 含 skill 引用的命令）、connect 变重的 `--no-guides` 逃生。
- [x] 5.2 与 `facet-pack-builder` / `yongyi connect` / openspec 的关系落 notes（本能力=把前者的"能力 skill"用后者的"connect 形态"、经 facet 自己的落点 pipeline 落地）。
