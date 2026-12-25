# Tasks: facet-capset-execution-context

> 机器可读的任务来源是 `tasks.yaml`；本文件是人读投影 + 勾选进度。
>
> 执行说明（2026-12-26）：本轮无 token 开波次，MainAgent 在 worktree `facet-capset-formalize-20261225-wt`
> 直接手工实现 2 张实现卡并逐条跑 `tasks.yaml` 验收命令，未派 Tide 卡、未建 wave、未写入 task_ledger
> （如实说明，不伪造 done 行）。

## 1. 实现

- [x] 1.1 宿主能力上下文构造器
  - 新增 `lib/capability-context.js`：`CAPABILITY_CONTEXT_SCHEMA="capability-context/1"`、
    `DEFAULT_CAPABILITY_CONTEXT_BUDGET_CHARS=32000`、`resolveCapabilityContextPacksDir`（显式参数 > `FACET_PACKS_DIR` >
    `<cwd>/packs` > 仓库 `packs`）、`loadCapabilitySkill`（manifest `skills[].content` 或 `pack/skills/<ref>/SKILL.md` /
    `pack/<ref>/SKILL.md`，拒绝路径穿越）、`buildCapabilityContext`（聚焦 systemPrompt：digest/目标/岗位/已装配能力清单/
    执行约束；仅内联选中 skill 正文并去 frontmatter；未选中正文不进入；预算截断/耗尽与缺 packs/正文有明确占位说明；
    MCP 能力诚实列清单；返回紧凑 `mounted` 摘要不含正文）。
  - 新增 `lib/capability-context.test.mjs`（6 用例）。
  - 证据：`context-suite-green` PASS（6/6）、`context-wired` PASS。
- [x] 1.2 工作会话注入 + 执行器留痕 + 文档
  - `facet/cli/work-session.mjs`：`openWorkHarnessSession` 在 `openAcpSession` 前基于 `task.card.capabilitySet` 构建上下文；
    `claude`/`acp` 走 ACP `systemPrompt`；其余 harness 返回 `promptPrefix`；无快照或 `FACET_WORK_CAPSET_CONTEXT=0` 不注入。
  - `packages/facet-kernel/src/work.js`：`createSessionHarnessExecutor` 在有 `promptPrefix` 时把
    `<promptPrefix>\n\n---\n\n<prompt>` 交 `turn`，并把 `capabilityContext` 写入 evidence 与 facts；旧路径形状不变。
  - 新增 `test/facet-work-capset-context.test.mjs`（5 用例：doubao promptPrefix、claude systemPrompt、无快照/开关关闭、
    执行器拼接与 evidence 留痕、legacy 形状）。
  - `docs/facet-work-nodes.md` 11.3 补「执行面能力集上下文」说明。
  - 证据：`capset-context-suite-green` PASS、`capset-context-wired` PASS；真实 packs 冒烟（proposer 快照 digest
    `sha256:1e56c65a…`，selected 3 条全部 injected、未截断，usedChars=11438、promptChars=12109）。

## 2. 评审与验证

- [x] 2.1 review（tide-reviewer 代审，MainAgent，2026-12-26，无 token 未派 review 卡）
  - 对拍 4 条 Requirement / 5 个 Scenario：仅选中 skill 正文内联、未选中不出现、frontmatter 去除、预算与缺 packs 降级、
    MCP 清单诚实说明、非法快照返回 null；`doubao`/`claude` 注入通道差异、无快照与 `FACET_WORK_CAPSET_CONTEXT=0` 旧行为；
    kernel 拼接 promptPrefix 与 evidence/facts 挂载摘要；无自动接 MCP 端点/无伪造工具。
  - 证据：`openspec-strict-zero` PASS、`spec-scenario-coverage` PASS、`blueprint-strict` PASS、回归 PASS。
- [x] 2.2 verify（tide-verifier 代验，MainAgent，2026-12-26）
  - 归档前后严格校验、蓝图严格校验、完整能力装配回归（手机派单/校准/定时 tick/闭环归因/上下文/会话执行器/工作引擎）
    全部通过；真实仓库 packs 冒烟构建上下文成功；未触发消耗 token 的真实 harness 会话，如实说明验证边界。
  - 运行树同步 local-wt / pump-wt 的 `capability-context.js`、`work-session.mjs`、kernel `work.js`、docs；broker 重启后
    `/api/health` 200，`/api/capability/loop?days=7` 与 `/api/facet/mobile/work?project=facet` 真实账本读数正常。