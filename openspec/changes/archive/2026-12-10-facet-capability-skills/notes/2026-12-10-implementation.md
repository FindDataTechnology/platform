# facet-capability-skills — 实现记录

## 做了什么

把 facet/tide 的"在任意 harness 里怎么用我"做成**随 CLI 发的第一方能力 pack**，`facet connect` 一条命令装进目标 harness：

- **`packs/facet-guide/`**（manifest + `skills/use-facet/SKILL.md`）、**`packs/tide-guide/`**（manifest + `skills/use-tide/SKILL.md`）：手写、可操作系统手册（真实命令 + MCP 工具名 + 何时触发）。
- **`facet/cli/facet.js`**：`installFirstPartyGuides()` / `installFirstPartyPack()`——用 `loadLocalPack`+`loadPackSkill` 从本地 packs 读正文，写进目标 harness 的 catalog `skillsDir`，每技能一条 applied-ledger（packId 记名，卸载精确撤）。**复用既有落点纪律，不新造路径。** `connectRun` 在铸键/MCP 后调用它；`--no-guides` 跳过。
- **packs 解析**：`firstPartyPacksRoot()` 先找 `dist/guides/`（发布态）再找 `../../packs`（仓内）；都没有如实报 absent，不假装装。
- **`scripts/build-facet-cli.mjs`**：构建时把 `packs/facet-guide`、`tide-guide` 拷到 `dist/guides/`（`dist/` 已在 npm `files`，故随包发）。

## 复用关系（5.2）

- **`facet-pack-builder`** 是"能力 skill 该长什么样/多手写"的范本——本 change 把同款 SKILL.md 用**机制**分发，而非再手拷一份。
- **`yongyi connect`** 是"一条命令按 harness 注入"的形态范本——但本 change 不写 hooks/受管纪律块（v1 只 skills），且经 facet **自己的 catalog 落点 pipeline**，不引外部 `skills` 包。
- **openspec** 是"随包发模板"的范本——本 change 同样把 packs 随 CLI 发、离线可得。

## 验证（真跑）

- `facet/cli/capability-guides.test.mjs` 4/4：两 guide 的 SKILL.md 落到 `~/.claude/skills/`；applied-ledger 按 packId 各记 1 条；revert 只撤 facet-guide 留 tide-guide；FIRST_PARTY_GUIDES 名单正确且 manifest 在。
- 手动实证：`installFirstPartyGuides({harness:"claude-code"})` → 文件落位；`facet uninstall facet-guide --target claude-code` → use-facet 删、use-tide 留。
- 发布态解析实证：伪造 `facet/cli/dist/guides/` → `firstPartyPacksRoot()` 正确返回 dist 路径。
- 回归：chat 6 + harness-config 7 + capability 4 = 17/17 绿。
- **dogfood**：装到本机真实 harness 后，本会话的可用技能列表里出现了 `use-tide`——guide 真被 harness 发现。

## 诚实边界（未做 / 未在本机）

- **4.2 真机 connect 端到端 —— 已跑**：sandbox HOME 里 `facet connect --key <stored> --target claude-code` 打**真 registry**（`mcp.finddatatech.cloud`）验键 200、返回 10 个 server；两个能力指南落 `~/.claude/skills/use-facet|use-tide`；ledger 落盘；`facet uninstall tide-guide` 只删 use-tide 留 use-facet。（用 sandbox HOME 避免污染真实 `~/.claude`。）
- **local build**：本机无 esbuild（8GB 规则不本地 build），`dist/guides/` 落位由模拟验证 + build 脚本已加拷贝步骤；真构建交 CI。
- **hooks 推迟（4.4 第二节 / 第二阶段）**：v1 不写 hook。第二阶段形态：新增 module kind `hooks`，按 catalog 每 harness hook 落点写命令型条目；**per-harness schema 必须逐家核实**——yongyi 实测 zcode 须 `hooks.events.<Event>`，写 `hooks.<Event>` 会静默禁用全部 hook（含别的工具装的）。hooks 执行代码=安全面，独立带门 change。
- **skill↔CLI 漂移机检（5.1）**：guide 里写死了命令名；建议后续加一条 CI 机检"guide 引用的 `facet`/`tide` 子命令仍在 `--help`/COMMANDS 表里"，防命令改了 guide 不跟。本 change 未加（留作增量）。
- **connect 变重逃生**：`--no-guides` 已提供；不装则 connect 行为=引入前。
