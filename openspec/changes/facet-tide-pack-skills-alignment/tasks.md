# Tasks

## 1. facet-chat 对齐（D1 根因示例错）

- [ ] 1.1 修 `packs/facet-guide/skills/facet-chat/SKILL.md`：`--harness` 示例改为 `dsh|acp`；豆包等外部 harness 的选型改写为 `facet harness set-default doubao` 后省略 `--harness`（或 `--harness acp`）；显式说明 `tide dispatch --harness <agent>` 与 `facet chat --harness` 语义不同；每条示例真跑冒烟（exit 0 / 接受 flag）

## 2. tide-dispatch 补能力与术语

- [ ] 2.1 `packs/tide-guide/skills/tide-dispatch/SKILL.md` 补 `--fleet <lane>`（lane 并行）、`--repos id:path:branch`（跨仓成对派发）、`--runner facet|acp` 的用途与示例（`tide dispatch --help` 核实 flag 形态），并说明 `--fleet` 缺省 = 单 lane
- [ ] 2.2 同文件统一术语为「backlog 波次」，与 `tide --help`、`backlog-<ts>` waveId 对齐

## 3. facet 技能补第一站与边界

- [ ] 3.1 四个 facet 技能（facet-install/connect/chat/harness）各加一条指向 `facet doctor` 的「新装机第一站」段（doctor 只读体检：node/harness/两把键/tide 台账）
- [ ] 3.2 tide-dispatch 加「何时不用 tide」边界段：单一 change、单轮问答、临时试跑 → 直接 `facet chat`，不必开波次

## 4. tide-status / tide-ask 复核

- [ ] 4.1 核对 tide-status 与 tide-ask 示例与 `tide --help` / `tide status --json` 实况（gate 三态描述、`--json` 面）一致，有漂移一并修
- [ ] 4.2 tide-status 技能：gate 表补第四态 `env_gated_pending`（含义：不记 pass；补法：`tide env-round`，随 tide-env-gated-round change 上）——由 tide-env-gated-round 与 tide-chat-session-continuity 两个 change 共引，本 change 是唯一落点
- [ ] 4.3 tide-ask 技能：删「去 worker 的 cwd 用 facet chat --resume last」兜底段，改「tide ask 自动按台账落位；旧任务用 --cwd」（随 tide-chat-session-continuity 上，同为唯一落点）

## 5. tide 循环补全：tide-merge 阶段技能

- [ ] 5.1 新建 `packs/tide-guide/skills/tide-merge/SKILL.md`（动词化，allowed-tools 与 tide-* 系列一致）：触发面「合并/收尾/gate pass 之后」；内容 = gate 三态判读（pass 才可合）→ 对账收敛产物（任务树/波次台账）→ 合并分支（按仓库纪律：只 add 自己文件、并行会话防撞、push 被拒不 reset）→ 同步远端 → 收尾（如归档 change）。示例真跑冒烟
- [ ] 5.2 tide-guide manifest 的 skills 清单加入 tide-merge；description 更新为四段循环表述

## 6. 同步链落纸

- [ ] 6.1 新建 `packs/facet-guide/README.md` 与 `packs/tide-guide/README.md`：源位置（`packs/<pack>/skills/*/SKILL.md`）、装机副本位置（通用 harness 技能目录写法 + 本机 `~/.claude/skills` 实例）、同步法（`facet install <pack> --target <harness>` 重装）、内容变更必 bump manifest version 的约定

## 7. 版本与同步落地

- [ ] 7.1 两份 manifest.json 版本 1.1.0 → 1.2.0（内容变化 ⇒ 新版本号；tide-guide 因新增技能，清单与版本同批更新）
- [ ] 7.2 本机重装两个 pack，diff 装机副本（`~/.claude/skills/{facet-*,tide-*}`）与 pack 源，逐字节一致

## 8. 收口

- [ ] 8.1 `openspec validate facet-tide-pack-skills-alignment --strict` 通过
- [ ] 8.2 archive 前按工作区纪律备份 specs；archive 本 change（guide-skill-cli-alignment 进 `openspec/specs/`）并提交

## Workflow follow-up

- 改的是公开 pack 内容，发布走 pack 发布通道（facet-pack-builder），发布后市场目录的 SKILL.md 与正本一致
- 装机副本同步已含在 7.2；其他机器的 harness 由各自重装 pack 同步