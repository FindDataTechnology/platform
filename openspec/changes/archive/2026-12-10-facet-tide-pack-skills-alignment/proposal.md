# Proposal

## Why

guide pack（facet-guide / tide-guide）里的 7 个 SKILL.md 是各 harness 里**第一个被读到的 facet/tide 文档**，但实测已对不上真实 CLI：`facet chat --harness doubao` 这条技能给出的示例命令直接报 `Unknown option`（`facet chat --harness` 只收 `dsh|acp`，选豆包要经 `facet harness set-default`），`tide dispatch` 的 `--fleet` / `--repos` / `--runner` 三个已上线 flag 一个都没进技能。技能被触发后第一步就教错命令，等于把分发面里最贵的文档变成负资产；且 pack 源 → 装机副本的同步链只活在个人记忆里，没有任何人知道改完怎么落盘。

组织形态上还有一个结构性缺口：参照 openspec 五技能模型（explore→propose→apply→sync→archive，一个功能循环一套阶段技能，每步一个家），tide 当前只有 dispatch/status/ask 三段，**gate `pass` 之后的合并收尾步没有家**——散落在 tide-status 一句「可合并」里，循环不闭合。

## What Changes

- 修正 facet-chat：`--harness` 取值改为 `dsh|acp`，豆包/cli 等的 harness 选择改写为 `facet harness set-default <name>` 后省略 `--harness`，并讲清「`tide dispatch --harness <name>` 与 `facet chat --harness` 语义不同」这一易混点。
- tide-dispatch 补全已上线的 `--fleet <lane>`、`--repos id:path:branch`（跨仓成对派发）、`--runner facet|acp`；wave 语义统一为「backlog 波次」，与台账 waveId（`backlog-<ts>`）对齐。
- tide-guide 新增 `tide-merge` 技能：gate `pass` 后的收尾步（对账收敛产物、合并分支、按仓库纪律同步远端），使 tide 循环补全为 dispatch→status/ask→merge 四段，与 openspec 五技能同构。
- 四个 facet 技能各加一条「第一站」指向 `facet doctor`（环境体检：node/harness/两把键/tide 台账），并补「何时不用 tide」的边界段（单一 change、单轮问答直接 `facet chat` 即可，不必开波次）。
- 两个 guide pack 补 README：源在哪（`packs/<pack>/skills/*/SKILL.md`）、装机副本位置与同步法（重装 pack）、版本 bump 约定。
- 两个 pack manifest 版本 1.1.0 → 1.2.0（tide-guide 因新增技能，manifest 的 skills 清单同步加入 tide-merge）。

## Capabilities

### New Capabilities
- `guide-skill-cli-alignment`: guide pack（facet-guide / tide-guide）随包分发的 SKILL.md 属于 CLI 的分发面，其命令示例与 flag 说明 MUST 与真实 CLI 行为一致，且 pack 维护时 MUST 有落纸的源→副本同步链。

### Modified Capabilities

（无——CLI 行为不变，改的是随包文档内容与其维护契约）

## Impact

- `packs/facet-guide/skills/{facet-chat,facet-connect,facet-harness,facet-install}/SKILL.md`、`packs/tide-guide/skills/{tide-dispatch,tide-status,tide-ask}/SKILL.md`：内容对齐。
- `packs/{facet-guide,tide-guide}/manifest.json`：版本 bump（内容变化 ⇒ 新版本号）。
- `packs/{facet-guide,tide-guide}/README.md`：新增（源与同步链固化）。
- 装机副本（`~/.claude/skills/*` 等）：经重装 pack 同步，本 change 不直接改副本。