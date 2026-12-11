# 开源技能包选型：六岗 skills / resources

日期：2026-12-08。结论：**不要整包安装 Superpowers 或 gstack**。它们是“方法论 + 一堆技能”的整体，整包会把全局行为改掉、把 context 撑大；潮汐只需要按岗位挑 2–3 个技能，pin 到 commit，随 pack 的 `skills[].files` 发布。

## 一、候选包与取舍

| 包 | 许可 | 值得搬什么 | 给谁 | 坑 |
|---|---|---|---|---|
| `anthropics/skills` | 多数 Apache-2.0；文档技能 source-available | `webapp-testing`（Playwright + `scripts/with_server.py`）、`skill-creator`、`mcp-builder` | worker / verifier / 平台维护者 | `webapp-testing` 依赖 scripts，pack 必须带 `files`；文档技能不要进产品 |
| `obra/superpowers` | MIT | `brainstorming`、`writing-plans`、`test-driven-development`、`systematic-debugging`、`requesting-code-review`、`verification-before-completion`、`finishing-a-development-branch`、`dispatching-parallel-agents` | proposer / worker / reviewer / verifier / steward | 整包 14 个技能会强制改变 agent 行为；只挑需要的，别全装 |
| `garrytan/gstack` | MIT | `office-hours`、`plan-eng-review`、`review`、`qa-only`、`ship`、`browse` | proposer / reviewer / verifier / steward | 23 个角色技能 + 自带浏览器二进制，重；`qa` 会改代码，潮汐用 `qa-only` 的只读思路 |
| `trailofbits/skills` | 逐插件（装前读 LICENSE） | `differential-review`（按 diff 做安全评审）、`static-analysis`、`variant-analysis` | reviewer（仅安全敏感变更） | 安全专用，不替代 spec 合规评审；需要 CodeQL/Semgrep 时才有完整价值 |
| `OthmanAdi/planning-with-files` | MIT | `task_plan.md` / `findings.md` / `progress.md` 三文件持久计划 | conductor | 带 hooks/scripts；ACP 目前只落 `SKILL.md`，脚本会丢，先别指望 |
| `mattpocock/skills` 的 `grill-me` | 装前读 LICENSE | 对计划做“拷问式”假设审查 | proposer | 纯文本，适合第一刀；比 `office-hours` 更轻 |
| `agentskills.io` 规范 | 开放标准 | `SKILL.md` frontmatter、`scripts/`/`references/`/`assets/`、渐进披露 | 全部 | 不是工具包，是格式；`allowed-tools` 仍是实验字段 |
| `@playwright/mcp` | Apache-2.0 | 浏览器工具面（navigate/snapshot/click/type/screenshot） | worker / reviewer / verifier | 不是 skill；headless，真身份要 CDP 或人工登录 |

## 二、逐岗推荐（第一刀，文本优先）

| 岗位 | 随包技能（vendored） | 自有技能 | resources | 说明 |
|---|---|---|---|---|
| conductor | `writing-plans`、`dispatching-parallel-agents` | `tide-wave-dispatch`、`tide-openspec-workflow` | 纯文本 | 计划拆到 2–5 分钟任务；派发走 task ledger，不靠 handoff |
| proposer | `brainstorming`、`grill-me` | `tide-gap-proposal`、`tide-openspec-workflow` | 纯文本 | 先拷问假设，再立 change；不写代码 |
| worker | `test-driven-development`、`systematic-debugging` | `tide-implementation`、`tide-openspec-workflow` | `webapp-testing` 的 `scripts/` 只在 UI 变更时附带 | 先红后绿；调试四阶段；UI 用 Playwright |
| reviewer | `requesting-code-review`；安全敏感时加 `differential-review` | `tide-review`、`tide-openspec-workflow` | 纯文本 | 只读 diff/CI；安全评审不替代 spec 合规 |
| verifier | `verification-before-completion`、`webapp-testing` | `tide-verification`、`tide-openspec-workflow` | `webapp-testing` 带 `scripts/with_server.py` + `examples/` | 没有命令输出/截图/CI run id 不算过 |
| steward | `finishing-a-development-branch`、`verification-before-completion` | `tide-merge`、`tide-openspec-workflow` | 纯文本 | 串行合并；先证据后合并；归档前备份 |

第一刀只搬文本技能，避免 `webapp-testing` 的 scripts 在 ACP 里丢失；第二刀补 `files` 物化后再把 `webapp-testing` 全量放进 worker/verifier。

## 三、resources 机制：pack 已经支持，但 ACP 只落一半

`fleet-packs/tooling/validate_manifest.py` 与 `paas/lib/skill-files.js` 已经支持 skill 包：

- `skills[]` 元素：`{name, description, content, frontmatter?, files?}`。
- `files`：相对路径 → 文本内容，最多 64 个文件 / 2MB；允许 `md/txt/json/yaml/py/sh/js/ts/...`；禁止绝对路径、`..`、反斜杠、以及任何 `SKILL.md`（会和生成的 SKILL.md 冲突）。
- `frontmatter`：可带 `allowed-tools`（实验），但真正的权限门仍是 `resources.mcpTools`。

这正是 Agent Skills 的 `scripts/` + `references/` + `assets/` 目录模型。问题在物化：

- `paas/agent-runner/compose-acp.js::materializeAcpWorkspace` 只遍历 `descriptor.skills`，把 `skillContents[skillPath]` 写成 `.claude/skills/<name>/SKILL.md`；**`skills[].files` 没有落盘**。
- `skill-materialize.js`（dsh 路径）有完整树写入；ACP 路径没有对齐。
- 所以现在把一个带 `scripts/with_server.py` 的 `webapp-testing` 放进 pack，worker 只会看到 SKILL.md，脚本不存在，技能里的命令全部失效。

修法：把 `skills[].files` 和 `frontmatter` 一起传给 `materializeAcpWorkspace`，按 `safePackagePath` 写全树；或者在 ACP 路径直接复用 `skill-materialize.js` 的渲染逻辑。修完之前，第一刀只搬纯文本技能。

## 四、不要做的事

1. **不要整包安装 Superpowers**：它会自动触发、改变全局行为；潮汐只需要 5 个文本技能。
2. **不要整包安装 gstack**：23 个角色技能 + 浏览器二进制，和潮汐的六岗重叠且更重；只借 `office-hours`/`review`/`qa-only` 的思路。
3. **不要把 `webapp-testing` 只拷 SKILL.md**：没有 `scripts/with_server.py`，它就不是可执行技能。
4. **不要把 `trailofbits` 的安全评审当通用评审**：它只看安全风险，spec 合规仍要 `tide-review`。
5. **不要把第三方技能直接当自己的**：pin commit、保留 license 头、在 pack 的 `notes` 里写来源。

## 五、来源

- https://github.com/anthropics/skills
- https://github.com/obra/superpowers
- https://github.com/garrytan/gstack
- https://github.com/trailofbits/skills
- https://github.com/OthmanAdi/planning-with-files
- https://agentskills.io/specification
- https://github.com/microsoft/playwright-mcp
