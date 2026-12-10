# Proposal

## Why

用户（人）看 `tide status` 只看到 `backlog-1796902416147`、`bl-facet-components` 这类内部主键，不知道是哪个任务；`tide-merge` skill 把 `assertMergeAllowed` / gate 四态枚举写给**人**读，而人只需要「能不能合、敲哪条命令」。三份实锤：CLI 渲染层 `scripts/tide.mjs:369` 丢掉了台账已有的 changeId/card.title；四份 tide skill 共 290 行里过半是 agent 内部语义；已安装 skill 是 v1.2.0、pack 源是 v1.3.0，漂移无任何闸发现。调研中途 `tide` 命令被并行会话改坏的 facet bundle 直接打挂（`Dynamic require of "fs"`），说明 CLI 冒烟也没有回归测试。根因是一个：**内部台账/状态机被当成 UI 暴露给人，技能正文人面机面混写。**

## What Changes

- **CLI 人读层**：`waveSummary` 增加 `changes[]`（从任务归并 changeId + card.title）；`status` / `list` 人读行以 change 名称开头、内部 id 退到行尾括号；默认只显示最近 10 个波次，`--all` 看全部；`show` 人读模式输出摘要头 + 折叠事件，不再裸吐 JSON。`--json` 结构化面保持兼容。
- **CLI 冒烟回归**：新增 `scripts/tide.test.mjs`（node --test）覆盖 `tide help` / 无参 / 未知子命令三用例 + status/list 渲染函数，入 CI。
- **Skill 分层**：四份 tide skill 正文（SKILL.md）压到 ≤60 行人读骨架（何时用 → 一条命令 → 真实输出样例 → 人会犯的错 → 失败怎么办）；内部枚举/判定/JSON 形状下沉到各 skill 的 `references/*.md`，信息不丢只换位置；样例输出必须与新 CLI 实际输出对拍。
- **安装漂移闸**：`scripts/check-tide-skill-sync.mjs` 逐文件比对 pack 源与安装副本的 hash + version，漂移给一行修复命令；带负例自证（改一字节必报）。
- **契约**：MODIFIED `tide-cli-surface`（人读行必须含 change 标识、默认值与 `--all`、help 测试义务）；NEW `tide-guide-human-surface`（skill 人面合同、禁用词、样例对拍、漂移可判）。
- **分发**：重装 tide-guide pack 同步安装面；重切 dist-opensource snapshot，`facet-tide` 与 `tide-guide` 各 bump 一个 patch 版本。

## Capabilities

### New Capabilities

- `tide-guide-human-surface`: tide 四份动词技能的人读面合同——SKILL.md 骨架、内部细节下沉 references/、CLI 样例对拍、安装副本与 pack 源漂移可判。

### Modified Capabilities

- `tide-cli-surface`: 人读输出必须给人身份（波次行与任务行带 change 名称）、默认限量与 `--all` 开关、`tide show` 人读不再以裸 JSON 为全部内容；help/无参/未知子命令三用例必须有自动化测试。

## Impact

- 代码：`paas-tide/scripts/tide.mjs`（渲染与 `waveSummary`）、新增 `scripts/tide.test.mjs` 与 `scripts/check-tide-skill-sync.mjs`。
- 技能：`paas-tide/packs/tide-guide/skills/{tide-dispatch,tide-status,tide-ask,tide-merge}/SKILL.md` + 新增各 `references/`。
- 安装面：`~/.claude/skills/tide-*`（经 pack 重装同步）。
- 分发：`paas-tide/dist-opensource/` snapshot、`@finddatatechnology/facet-tide` 版本、`tide-guide` pack 版本。
- 规范：`openspec/specs/tide-cli-surface/spec.md`（delta）+ 新增 `openspec/specs/tide-guide-human-surface/spec.md`。
- 风险：并行会话正在改 `facet/cli/facet.js`（未提交 +16 行，当前已把 `tide` 打挂）；本变更只改源与技能，不碰 bundle。验收需在 bundle 恢复后进行。
