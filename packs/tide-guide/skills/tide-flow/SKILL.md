---
name: tide-flow
description: 三车道流程编排：先分道（tide-goal：deep / demo / fix）；deep 走目标契约→蓝图→战役→厚 change→派发→验收合并→归档→自迭代下一轮，demo/fix 各走轻流程不套重流程。当用户说从头走一个需求、帮我走全流程、把这个想法从调研到上线走一遍，或要做范式/规范变更（Ability 规范、领域范式、蓝图）时使用。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(git:*), Bash(npx:*)
license: MIT
metadata:
  author: finddata
  version: "1.70.0"
---

> **入口梯度**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide`（逐级降级，语义等价）；档位与自检见 `tide-onboard`。
# 全流程管控（tide-flow）

> **流程型 skill**：先分道，再只走该走的那条道。deep 是唯一走完整流程的道。

## 可验证性红线（所有车道强制，先于实现）
**写测试代码时就产出可被 Tide verify 消费的证据。** 动代码前写清可观察判据（Given/When/Then、命令或界面）再实现：
- 新增/修改测试必须登记 `verification/verification.yaml` binding（`blueprint` / `story` / `scenario` / `tests`）；未被引用的测试不算交付；提交前跑 `node scripts/check-verifiability.mjs --base origin/main --head HEAD`，失败先补 binding/测试；临时豁免只能写 `verification/verifiability-waivers.json`（files/reason/owner/未来 expires）。
- 改用户可见界面（`web/src/**`、`facet/web/src/**`、`packages/core/src/shared/components/**`）必须补/改 `visual: true` 的 Playwright 用例；CI 证据模式自动截图+录屏，缺一不通过。
- 跨进程/服务/存储/协议边界至少一条真实链路测试（真进程/真盘/真 IO/HTTP）；mock 只能补充，`evidenceMode: mock|mixed` 必须写 note，不得冒充 real。
- 完成口径：CI 或 `tide-verification.mjs ingest` 生成 `verification/iterations/<id>/` 并同步到看板 `#/tide?view=evidence`；只过本地单测、只推 main 或只有口头结论都不算。

## 动作治理红线（涉及发布 / 删除 / 外部副作用动作时强制）
按 `facet-governance`（facet-guide）与 `docs/action-governance.md` 接入动作治理（RBAC 在先、`action-descriptor/1`、统一 `evaluateActionGovernance` 边界、默认全自动、L5 生产审批只由真实的人拍板）；完整细则见 references/durability.md（agent 用）。
## 范式与资产耐久性红线（碰规范资产前强制）
`abilities/**/ability.json`、`docs/domain-patterns/**`、`product-blueprints/*.yaml`、平台能力表是 `spec`：内容变化必须抬 `version`（范式文件只能新增 `id@version`，不得同版本改写）；改 Ability 先跑 `node scripts/durability.mjs ability-change --from old.json --to new.json`。普通实现改动不拦；范式变更后只按 `node scripts/durability.mjs plan` / `rebuild --write` 重建 stale 产物，不全仓手改生成物；提交前 `durability.mjs check`。强 AI 在锁内自由重写实现，Harness 负责锁/边界/增量重建回执；细则见 references/durability.md（agent 用）。

## 第 0 步：入口自检 + 分道

```bash
tide status            # 只读探测：当前波次与 change 在途状态
```
无输出或异常 → 先 `tide-onboard`。
**新需求先读 `tide-goal` 让用户拍板分道**（deep / demo / fix），分道结论写进回复；未拍板不得立 change。

## Input

- `--lane deep|demo|fix`：用户已拍板的分道；缺省时按 `tide-goal` 问一次，不猜。
- `--change <id>`：已有 change 续跑，缺省从用户话语推断；歧义或多个在途未指明 → 列出让用户选。
- 无 change 且用户明确要从头走 → 从深做第 1 步开始。

## Handle states

- **If lane = fix**：不建 change、不派波次——定向修 + 绑定了蓝图场景的测试 + 提交，说清「症状/根因/验证」，结束；一行记进 `docs/fix-log.md`。fix 同样受可验证性红线约束：改 UI 仍要有 `visual: true` Playwright binding，改源码仍要同批改绑定测试，跑 `scripts/check-verifiability.mjs` 通过；不因“只是快修”就免证据。
- **If 问题是「上线了吗 / 我这能不能用」**：走「特殊处置」（见下节），不当 deep、不当普通 fix。
- **If lane = demo**：时间盒原型 + `docs/demos/<slug>.md`，结束请用户拍板 go（升 deep）/ no-go（丢弃）。
- **If lane = deep 且无 flow-state.md**：从第 1 步开始。
- **If flow-state.md 已存在**：从第一个 `pending`/`running` 步续跑；命中拍板节点且 decision 为空 → 先补拍板。

## 内置开发流程模板（deep change 的执行拓扑）
查看：`tide flow list`（`--dev` 只看开发流程）；`tide flow show <id|alias>`（节点/角色/门禁）；`tide flow resolve <changeId>`（某个 change 实际选中的模板、原因、traits）；`tide flow summary`（活跃 change 流程分布，与 `/api/tide/runtime` 同口径）。

| 流程 | 写法 `flow_template` | 节点链 | 何时用 |
| --- | --- | --- | --- |
| 完整开发流程（默认） | `tide-full`（模板 id `tide-standard`） | implement → review → verify → merge → closeout | 核心能力、跨模块、调度/合并闸门/判据/公开接口；不写即默认 |
| 简易开发流程 | `tide-simple`（模板 id `tide-fast-fix`；或 `review_verify: combined` 自动命中） | implement → review-verify → merge → closeout | 中小改动、单点修复：审核+验证合成一个 judge 节点，仍保留 merge 与 closeout |
| 环境依赖流程 | `tide-env-gated` / `tide-env`（tasks 全 `cls: env-gated` 自动命中） | implement → env-round → verify → merge → closeout | 验收依赖真机/集群/线上/外部环境证据 |
| 快速修复流程 | `tide-hotfix`（模板 id `tide-quick`，或 `tier: quick`） | quick-implement → closeout | 极小改动薄路径（单 implement 卡、无 merge 卡）；调度/合并/判据面禁用 |

选择规则是确定性的（AI 不参与）：显式 `flow_template`（proposal frontmatter 或 `tasks.yaml` 顶层，后者优先；支持 id/别名/`id@version`）> landed > `tier: quick` > `review_verify: combined` > 全 env-gated > 默认完整流程。未知显式模板 fail-closed（不派发、不静默回退），用 `tide flow resolve <changeId>` 核对；详见 `docs/development-flows.md`。立 change 时默认完整，中小改写 `flow_template: tide-simple`（或 `review_verify: combined`），环境依赖写 `tide-env-gated` 或 tasks 全标 `env-gated`；已 landed change 由 `tide closeout --apply` 确定性收口。

## 开发模式插件（多模式 Sprint：fast-sprint/bdd/spec-driven/ddd/discovery/tdd/hybrid/solution-design）

多 story 高并发迭代不是 change 车道：需要从蓝图/活跃 change 缺口按模式组织 sprint、按阶段注入方法/门禁/角色/对象文档/能力装配并由 18 槽自动集成落地时，转 `tide-sprint`。`facet mode list|show|validate --strict-abilities` 查看/校验 8 个内置模式（可继承或市场安装自定义模式），`facet mode recommend --goal "..."` 让 AI/客户选择，`facet mode use <id|auto>` 切换泵的开发模式；`facet mode experiment start/status/report/apply` 做跨 Sprint 模式对照实验（verdict/report/显式 apply），`/sprint` 看板看进度、实验面板与阶段覆盖。与 `tide flow` 的 change 执行拓扑分工见 `docs/development-flows.md`；开发哲学、八模式矩阵、决策树与阶段组合见 `docs/tide/development-philosophy.md`，快速上手见 `docs/tide/development-modes-tutorial.md`，操作细节见 `tide-sprint`。
## flow state（deep 专用，中断可续）
唯一状态文件 `openspec/changes/<change-id>/flow-state.md`；每步变化立刻写：

```markdown
# flow state for <change-id>
lane: deep
step1_goal: done | step2_explore: done | step3_blueprint: done | step4_change: running
step5_dispatch: pending | step6_accept: pending | step7_archive: pending | step8_next: pending
decision_goal: <谁/何时确认了哪版目标契约；逐条改了什么>
decision_program: <谁/何时确认了哪些里程碑进战役>
```
每步取值：`pending` / `running` / `done` / `blocked`（附一句原因）。两个 decision 必须写具体结论，写「已确认」不算拍板。

## 第 1 步：目标契约（tide-goal）

用户已拍板 deep 但目标契约未落盘 → 跑 `tide-goal`：目标对齐 7 问 + 世界级基准（`benchmark` 三件套）+ 反目标 → 全文打印确认后写蓝图。**人拍板**：`decision_goal` 写具体结论。

## 第 2 步：调研与蓝图（tide-explore）

```bash
tide blueprint list
tide blueprint show <domain>
```

按 `tide-explore` 核对已有能力，把目标落成用户故事（Given/When/Then，真实数据可红）与 `benchmark` / `principles` / `anti_goals`。蓝图草稿全文打印对话，用户确认后落盘。

## 第 3 步：蓝图机检闸

```bash
node scripts/check-product-blueprint.mjs --strict product-blueprints/<domain>.yaml
```

非零 → 回 explore 修，未绿不得宣称蓝图完成。

## 第 4 步：拆战役 → 立厚 change

- 把蓝图拆成战役（3~6 个 milestone）；**人拍板** `decision_program` 一次，之后自动推进。
- **deep change 体量门槛**：`lane: deep` + `stories: [...]` + `## Stories`；≥1 条故事 Scenario 真实数据红→绿；有代码/行为增量；≥半天工时（典型 ≥2 张实质 implement 卡或 ≥4 文件）。小于此 → 并入相邻 change 或走 fix。
- **禁止纸面 change**：story-evidence / deepen-* / carry-*-stories / 纯规格补记不单独立 deep change。
- 按体量选内置流程（见上节，默认完整；中小改 `flow_template: tide-simple`；环境依赖 `tide-env-gated`；调度/合并/判据面不用 `tide-hotfix`），再写 proposal/specs/design/tasks.yaml：

```bash
openspec context --json             # root 为 null 就停手
openspec new change "<change-id>"
openspec validate "<change-id>" --strict
```

战役已授权时不逐 change 找用户批范围——AI 自定。

## 第 5 步：派发（tide-dispatch）

```bash
tide dispatch --changes <change-id> --repo <repo> --cwd <worktree> --dry-run
# plan 没问题去掉 --dry-run 真派
```

派前四件：tasks.yaml 在、--cwd 是隔离 worktree、harness 有凭证、零 worker 有退路；先 `tide flow resolve <change-id>` 确认选中模板（未知 flow_template 会 fail-closed 不派发）。派后：`tide status --wave <waveId>`。

**先看机制再派**：`tide dispatch-modes [--change <id>] [--json]` 列出 single / small-batch / goal-session；智能体按现场自主选择（小 change 合批、大 change 单走，同目标多 change 可 owner 会话统筹）。

## 第 6 步：验收合并（tide-merge）

```bash
tide admit --change <change-id>      # exit 0 才可合
tide dispatch --changes <change-id> --role steward --repo <repo> --cwd <worktree>
```

admit exit 0 且三段齐 → steward 合并归档，**不再逐 change 等主人放行**（主人可随时叫停）。exit 1 → 按点名补证据。

**verify 节点的证据链（受管映射）**：验证岗/审核岗把 GitHub Actions E2E 原始材料导入后，在 `openspec/changes/<change>/notes/verify-evidence-map.json`（schema `verify-evidence-map/1`）建立受管映射，经 `node scripts/tide-map-evidence.mjs --check` 干跑、再映射成 `verify-evidence-bundle/1`；DRAFT（`verdict:blocked`）不算通过，`mapping-resolution.json` 等快照被改会直接被 gate/看板 provenance 拒绝。看板 `#/tide?view=mappings` 看映射状态、`#/tide?view=evidence` 看客户可见证据；完整命令与卡点读 `tide-evidence`。

## 第 7 步：归档

```bash
openspec validate <change-id> --strict
cp -R openspec/changes/<change-id>/specs/ /tmp/规格备份-$(date +%Y%m%d-%H%M%S)/
openspec archive <change-id>
```

对账：文件全在、分支已合、远端已推、台账 closed；蓝图故事证据/状态更新。

## 第 8 步：自迭代（不等主人发令）

归档后立刻写 `openspec/changes/<change-id>/next.md`（或在蓝图 history 记一笔）：哪条故事转绿了/证据在哪；距目标契约与世界级判据还差什么；下一个厚 change 是什么（或「目标已达成」）。已批准战役内的下一步 → 交 proposer 或下一轮 `tide-flow` 自动推进；只有目标冲突、预算/WIP 超限或主人叫停才停。

## 特殊处置：发布 × 快修联用（2026-12-21）

触发：用户问「上线了吗 / 现在是什么状态 / 我本地或线上能不能用」，或判定某个能力是否真交付。

规则（全文与反例见 `docs/development-lanes.md` §十）：

1. **线上只认实证**：读 `origin/main` 的部署清单 + 集群/线上实际读数（`kubectl`、用户可见面 `curl`、in-pod 探测）。不拿本地旧克隆或上一次记忆当线上事实。
2. **完成 = 用户可见面能跑**：能安装、能运行，本地或线上实测过。只进 main / 只在帮助页文案 / 只过单测，都**不算**完成；AC 里至少有一条必须钉在用户可见面。
3. **tag 是挂载语义**：tag 挂在用户身上、与用户绑定，不是「一个功能一个 tag」；禁止把「新发/改 tag」当作上线前提、完成条件或需求拆分单位来陈述。
4. **一次走完，不反复请示**：`paas-release`（出片 → ccr 实证 → GitOps 滚清单 → ArgoCD → in-pod 实证）与 fix 车道（定向修 + 定向测试 + 提交）联用一次落地；碰架构/公共接口/安全才升 deep。

## 人拍板节点

deep 全程只有两次：① **目标契约**（含世界级基准）；② **战役里程碑**。其余自动；人可 veto。

## Output

完成后向用户报告：
- 分道结论 + 各步最终状态 + 两次拍板结论；
- 归档结果 + 对账四项 + `next.md` 的下一轮计划摘要；
- 半途中断：flow-state 当前卡在哪步、缺什么。

## Guardrails

- 不替用户分道、不替人拍板目标契约与战役，也不在战役内逐 change 求批准。
- deep 只收能力切片：不立纸面 change、不立 8 分钟小 change；不合格并入或降道；demo/fix 不得借 deep 名目立 change。
- 对话即读面：目标契约、蓝图草稿、战役、next 摘要必须完整打印正文，不得只说「已写入 <路径>」。
- 不 `git reset --hard` 解冲突；不重派 blocked 卡——先 `tide ask` 补证据。
- 不把「发/改 tag」当上线前提或需求颗粒度，不据本地旧克隆判线上状态，不拿「只进 main/只过单测」当完成（见特殊处置）。
- 不跳过可验证性红线：没有可观察验收判据、没有登记 binding、UI 改动没有视觉 Playwright 证据、失败/缺证据仍宣称完成，一律打回。

## Entry types

- **模糊**（「从头走一个需求」）→ 先 `tide-goal` 分道，再按对应车道走。
- **点名**（「续跑 <change-id>」「走 deep」）→ 读 flow-state.md 续跑或直接进对应道。
- **半途下船**（只想调研/只想提案）→ 跳单步 skill；`tide-flow` 是编排面不是锁链。