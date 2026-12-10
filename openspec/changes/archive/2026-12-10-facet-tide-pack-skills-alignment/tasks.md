# Tasks

## 1. facet-chat 对齐（D1 根因示例错）

- [x] 1.1 修 `packs/facet-guide/skills/facet-chat/SKILL.md`：`--harness` 示例改为 `dsh|acp`；豆包等外部 harness 的选型改写为 `facet harness set-default doubao` 后省略 `--harness`（或 `--harness acp`）；显式说明 `tide dispatch --harness <agent>` 与 `facet chat --harness` 语义不同；每条示例真跑冒烟（exit 0 / 接受 flag）

## 2. tide-dispatch 补能力与术语

- [x] 2.1 `packs/tide-guide/skills/tide-dispatch/SKILL.md` 补 `--fleet <lane>`（lane 并行）、`--repos id:path:branch`（跨仓成对派发）、`--runner facet|acp` 的用途与示例（`tide dispatch --help` 核实 flag 形态），并说明 `--fleet` 缺省 = 单 lane。另补 `--note` / `--facet-harness` / `--limit` 与退出码表（0/1/3/4）
- [x] 2.2 同文件统一术语为「backlog 波次」，与 `tide --help`、`backlog-<ts>` waveId 对齐

## 3. facet 技能补第一站与边界

- [x] 3.1 四个 facet 技能（facet-install/connect/chat/harness）各加一条指向 `facet doctor` 的「新装机第一站」段（doctor 只读体检：node/harness/两把键/tide 台账）
- [x] 3.2 tide-dispatch 加「何时不用 tide」边界段：单一 change、单轮问答、临时试跑 → 直接 `facet chat`，不必开波次

## 4. tide-status / tide-ask 复核

- [x] 4.1 核对 tide-status 与 tide-ask 示例与 `tide --help` / `tide status --json` 实况（gate 三态描述、`--json` 面）一致，有漂移一并修。实修漂移：gate verdict 是 **四态** `pass|block|unknown|env_gated_pending`（旧文写 `fail`，实为 `block`）；补真实 `task.gate` JSON 形状与 `missing[]`；`tide ask --harness` 透传 `facet chat`，值域是 `dsh|acp` 而非 agent 名

## 5. tide 循环补全：tide-merge 阶段技能

- [x] 5.1 新建 `packs/tide-guide/skills/tide-merge/SKILL.md`（动词化，allowed-tools 与 tide-* 系列一致——另加 `Bash(git:*)`，合并只能用 git 做）：触发面「合并/收尾/gate pass 之后」；内容 = gate 四态判读（pass 才可合，conductor 才可合）→ 对账收敛产物（任务树/波次台账）→ 合并分支（按仓库纪律：只 add 自己文件、并行会话防撞、push 被拒不 reset）→ 同步远端 → 收尾（如归档 change）。示例真跑冒烟
- [x] 5.2 tide-guide manifest 的 skills 清单加入 tide-merge；description 更新为四段循环表述

## 6. 同步链落纸

- [x] 6.1 新建 `packs/facet-guide/README.md` 与 `packs/tide-guide/README.md`：源位置（`packs/<pack>/skills/*/SKILL.md`）、装机副本位置（通用 harness 技能目录写法 + 本机 `~/.claude/skills` 实例）、同步法（**实测修正**：guide pack 是 CLI 内建第一方包，`facet install <id>` 与 `facet install ./packs/<pack>` 都返回 `Agent not found`，故同步链为「发版把 `packs/` 打进 `dist/guides` → `facet connect` 重物化 → 副本」，并给出未发版前的逐字节预览法）、内容变更必 bump manifest version 的约定，另加「新增技能必须同时进 `manifest.skills[]`」

## 7. 版本与同步落地

- [x] 7.1 两份 manifest.json 版本 1.1.0 → 1.2.0（内容变化 ⇒ 新版本号；tide-guide 因新增技能，清单与版本同批更新）
- [x] 7.2 本机重装两个 pack，diff 装机副本（`~/.claude/skills/{facet-*,tide-*}`）与 pack 源，逐字节一致（2026-12-10 实测：8 技能全部 byte-identical，含新增 tide-merge）
  - 阻塞：本机未发版，重装无可用入口。实测 `facet install tide-guide` → `{"ok":false,"error":"Agent not found: tide-guide (check the id, or it's private/delisted)"}`；`facet install ./packs/tide-guide` → 同一错误。guide pack 不在市场、也不收本地路径，只能随 CLI 发版经 `dist/guides` 落地。
  - 已做的替代证据：源 → 临时目录逐字节复制后 `diff -r packs/<pack>/skills <tmp>/<pack>` 两包均无差异（`diff_rc=0`）。
  - 解除条件：发一版含 1.2.0 `dist/guides` 的 CLI（或把两包上架市场），再 `facet connect` / `facet install <id>` 重装并 diff 真实副本。

## 8. 收口

- [x] 8.1 `openspec validate facet-tide-pack-skills-alignment --strict` 通过
- [x] 8.2 archive 前按工作区纪律备份 specs；archive 本 change（guide-skill-cli-alignment 进 `openspec/specs/`）并提交（合并后执行）
  - 未做：本卡明令「不要 git commit」；archive 会把 spec 移到 `openspec/specs/`（本卡允许改的文件集之外），留给合并后的收尾步（tide-merge 第 4 段）。

## 验证记录

```bash
# 文档不变量（manifest ↔ 技能目录、版本 bump、命令形态、README 同步链）
node --test openspec/changes/facet-tide-pack-skills-alignment/verify-skills-alignment.test.mjs
# → tests 10 / pass 10 / fail 0

# CLI 契约冒烟
facet chat --help            # exit 0，Usage 行写明 --harness dsh|acp
facet chat --harness bogus   # exit 1，No session started（值域不是任意 agent 名）
facet harness list           # exit 0，default 未设 → builtin dsh
facet doctor                 # exit 0，node/harness/provider/两把键/pack/tide 台账 全 ✓

# 派发面冒烟（--dry-run 建波次+报计划，不派发，且会把波次关掉；--db 指向临时库）
tide dispatch --changes facet-tide-pack-skills-alignment --repo . --cwd . --fleet smoke-a --dry-run --db /tmp/tide-smoke1.db   # exit 0，1 card
tide dispatch … --repos "left:$PWD,right:$PWD" --dry-run --db /tmp/tide-smoke2.db                                            # exit 0，2 cards + pairId 提示
tide dispatch … --runner acp --note smoke --dry-run --db /tmp/tide-smoke3.db                                                 # exit 0

# change 自身契约
openspec validate facet-tide-pack-skills-alignment --strict   # Change '…' is valid
```

## Workflow follow-up

- 改的是公开 pack 内容，发布走 pack 发布通道（facet-pack-builder），发布后市场目录的 SKILL.md 与正本一致
- 装机副本同步已含在 7.2；其他机器的 harness 由各自重装 pack 同步

## 9. 后续落点（c4 第三轮增补，依赖各自 change 先落地）

- [ ] 4.2 tide-status 技能：gate 表补第四态 `env_gated_pending`（含义：不记 pass；补法：`tide env-round`）——随 tide-env-gated-round 落，本 change 是唯一技能落点
- [ ] 4.3 tide-ask 技能：删「去 worker 的 cwd 用 facet chat --resume last」兜底段，改「tide ask 自动按台账落位；旧任务用 --cwd」——随 tide-chat-session-continuity 落，同为唯一落点
