# Design

## Context

见 proposal「Why」。本设计只补装配面与上岗面之间的缺口，事实基线（均在本机核实）：

- 13 个安装 target 与各自的技能目录：`SKILLS_SUBDIR`，`facet/cli/facet.js:1348`；MCP entry 五种形状：`MCP_TARGETS`，`:1415`。
- 第一方指南落地：`installFirstPartyPack` 只写 `SKILL.md`（`facet/cli/facet.js:1866-1882`），`facet connect` 调用它（`:2956-2966`）；`FIRST_PARTY_GUIDES = ["facet-guide","tide-guide"]`（`:1864`）。
- dist 快照：`scripts/build-facet-cli.mjs:319-333` 只拷 `manifest.json` + 每技能 `SKILL.md`。
- doctor：只读检查 node/target/数据目录/磁盘/harness/pack/provider/两把键/台账，末尾给唯一下一步（`facet/cli/facet.js:5251-5439`）。
- 执行线解析：`resolveHarness` 的层序 explicit > agent > pack > default > builtin(`dsh`)（`facet/cli/harness-config.mjs:68-86`）；`tide dispatch` 的 `--facet-harness` 在 `scripts/tide-run-backlog.mjs` 没有读取点（arg 读取点 `:101-933`，含 `--harness` `:118`/`:171`；无 `--facet-harness`），文档里的缺省说明与实现不一致（`packs/tide-guide/skills/tide-dispatch/references/dispatch-internals.md` flag 表）。
- 角色包默认路径：`path.join(REPO_ROOT, "..", "fleet-packs", "tide", "tide-coding-roles")`，缺失时真派被拒（`scripts/tide-run-backlog.mjs:127-155`）。
- `facet tide …` 是 `tide …` 的等价入口（`facet/cli/facet.js:8094-8099` 转发到 `scripts/tide.mjs`）；published CLI 也可 `npx @finddatatechnology/facet tide …`。
- pack 技能可携带附件：`skill.files` 由 `writeSkillTree` 物化（`skill-materialize.js:284-300`），`loadPackSkill` 会带出 `files`（`facet/cli/facet.js:5991-6014`）——能力已有，第一方安装路径没用。

## Goals / Non-Goals

**Goals:**

- 任意 harness 装完 tide-guide 后，第一个问题有三档之一的**可行动答案**（命令档真跑、工具档/对话档给可复制清单并声明边界）。
- 入口（`tide`/`facet tide`/`npx …`）与自检（doctor/harness list）成为技能的显式第一步，而不是隐含前提。
- 安装输出与 doctor 在用户/ AI 最可能看到的时刻给出下一步。
- 安装落整棵技能树，让「装完」等于「技能全文到位」。

**Non-Goals:**（见 proposal）不改 `tide` 语义、不发布 npm 包、不新建 tide MCP 读面、不解决角色包分发、不删 `allowed-tools`。

## Decisions

### D1 「装完就能工作」= 三档之一的可行动答案，不是全绿

**选择**：最小判据定义为：用户问第一个问题时，AI 能在当前环境给出**可行动答案**——命令档给出真实命令结果（含诚实的「还没有波次」）；工具档给出 MCP/市场可查结果 + 台账由用户贴回；对话档给出可复制命令清单与边界声明。三档共同要求：不空答案、不伪造执行。

**理由**：全绿（provider/两把键/worker 全配）不是「装上就能工作」，而是「配置完成」；把 onboarding 绑在全绿上会让大多数新用户第一跳就失败。可行动答案才是 harness 无关、用户可感知的判据。

**备选（否）**：以 `facet doctor` 退出码 0 为判据——它把环境完备误当可工作，且纯聊天 harness 永远做不到。

### D2 技能不分叉成三份，运行时自判档位

**选择**：一份 `SKILL.md` 内声明三档与探测顺序，由 AI 在**读取时**用 `command -v tide` / `command -v facet` / 工具可用性自判；`tide-onboard` 承载完整判据，其余技能只留一行前置指路。

**理由**：安装时无法可靠预知运行时工具面（同一 harness 不同会话/权限不同）；三份副本会立刻漂移，且 manifest 与一致性闸都要三倍维护。判据源是 `lib/harness-catalog.json` 的 install 段（静态事实）+ 运行时探测（动态事实），两者都不需要在安装时冻结。

**备选（否）**：按 target 生成 Bash 版/MCP 版/提示版三套技能——同一 harness 可能同时具备多档，安装时切分反而丢能力。

### D3 CLI 引导放在三个「必经时刻」，共用一份文案函数

**选择**：

1. `facet connect` 第一方指南落地后打印下一步块（安装完成是用户/AI 最可能读输出的时刻）；
2. `facet doctor` 增一行 tide 入口（体检是「从哪开始」的官方入口）；
3. 每份技能正文一行入口自检（AI 直接读技能时也不会漏）。

文案由 `facet/cli/facet.js` 的纯函数 `onboardingNextSteps({ tideEntry })` 生成，三处不各写一份字面量。`--json` 契约不变（`install --json` 的字段集不动，connect 无 `--json`）。

**理由**：单放 manifest 字段不可见（安装输出不读它）；单放技能正文会漏掉「AI 没读到技能就开始敲 `tide`」的路径。三个时刻覆盖人读、机读、技能读。

**备选（否）**：manifest 新字段 `onboarding`——没有消费者，等于文档。

### D4 frontmatter 取可移植子集，`allowed-tools` 退为提示

**选择**：技能语义只依赖 `name` / `description`；`allowed-tools` 保留（Claude Code 仍用它做权限门），但正文必须在不依赖它时语义完整；每份技能必须有入口自检行或指向 `tide-onboard`。

**理由**：13 个 target 中只有部分消费 `allowed-tools`；把它当语义前提会让其余 harness 读到一份「没头」的技能。保留字段是零成本兼容，去掉字段是破坏 Claude Code 的权限面。

**备选（否）**：删除 `allowed-tools`——Claude Code 会放宽工具权限，不是可移植而是降安全。

### D5 零 ACP worker 不裸跑：内建 dsh + dry-run 两条明路；无角色包如实拒绝

**选择**：`tide-onboard` 明确：

- 没有 ACP agent 时，默认执行线是内建 `dsh`（`resolveHarness` 的 builtin），只要 `facet provider` 的模型键；`--dry-run` 只验计划、不需要 worker。
- 没有角色包时，真派会被 `scripts/tide-run-backlog.mjs` 拒绝；给 `--pack <role-pack>` 或显式 `--no-role`，并标注后者丢失实施岗约束。

**理由**：让默认路径可跑（dsh）比让用户先配一个 ACP agent 更符合「装完就能工作」；但角色包是实施岗约束的载体，不能悄悄降级成裸跑，所以只给显式 A/B 口。

**未解（交跨簇）**：角色包不随 npm 包分发（`scripts/tide-run-backlog.mjs:127` 指向 sibling 目录）。根治要 distribution change；本 change 只保证技能如实说明，不让用户撞了才知道。

### D6 安装落整棵技能树

**选择**：`installFirstPartyPack` 在写 `SKILL.md` 的同时，把源技能目录的 `references/**`（以及声明的 `skill.files`）复制到目标目录；dist 快照同步拷 `references/**`。复用 `writeSkillTree` 的 `files` 物化能力，不新写一套落盘。

**理由**：五份技能的 agent 面细节都在 `references/`；只落 `SKILL.md` 等于给了一半说明书。README 已承认 `facet connect` 只写 SKILL.md、靠 `--fix` 补——把已知缺口收口，而不是继续让用户跑第二条命令。

**备选（否）**：让技能正文自包含、删掉 references——违反 `tide-guide-human-surface` 的分层，且正文行数上限撑不住。

### D7 文档按代码事实修正，不猜

**选择**：`tide-dispatch/references/dispatch-internals.md` 的 flag 表按实现改：`--harness` 的缺省由 `resolveHarness` 决定（无显式/配置时 = 内建 `dsh`），`--facet-harness` 标注「当前实现未读取（保留为兼容 flag）」。`--runner` 缺省仍是 `facet`。

**理由**：onboarding 技能会引用这张表；表错则新用户按错默认排查。已知 `--harness doubao|claude` 是 agent 名、`--facet-harness` 是运行线的旧说法，与实现不一致。

### D8 machine gate 用现有测试文件，不新造脚本目录

**选择**：`facet/cli/guides-alignment.test.mjs` 增结构断言；新增 `facet/cli/facet-onboarding.test.mjs` 测纯函数与安装树。纯逻辑抽成 `facet.js` 导出函数（`tideEntryLadder` / `onboardingNextSteps` / `doctorTideRow`），不依赖进程状态。

**理由**：`guides-alignment.test.mjs` 已经承担 manifest↔skills↔版本的一致性；把新契约放同一处，红的时候指名文件。纯函数测试不需要起 CLI，CI 可跑。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 技能正文加前置行触发 60 行上限 | 前置行压到 1-2 行；细节进 `tide-onboard`，不复制到五份 |
| doctor 新增行改变脚本解析 | 新行是**咨询态**（`ok=null`），不改变退出码；机器面仍是 `--json` 与退出码 |
| connect 输出被当契约解析 | connect 无 `--json`；人读 prose 既有先例，测试只断言「含下一步」 |
| 新技能未进 manifest 导致不安装 | 一致性闸断言 `manifest.skills[] == skills/` 目录集合并点名 |
| dist 快照体积 | 只多几份 markdown；`PACK_LIMITS` 不涉及 guides |
| 用户仍撞角色包默认路径 | `tide-onboard` 提前说明 + 给 `--pack`/`--no-role`；根治记入跨簇 follow-up |

## Migration Plan

1. `packs/tide-guide/skills/tide-onboard/` + manifest（`skills[]`、`i18n.en.skills`、version 1.5.0 → 1.6.0）；六份 `SKILL.md` 的 `metadata.version` 一起跟到 1.6.0（`guides-alignment.test.mjs` 钉 manifest == 每份技能 version）；README 技能树。
2. 五份既有 `SKILL.md` 加前置行；`dispatch-internals.md` 表修正。
3. `facet/cli/facet.js`：纯 helper、connect 下一步、doctor 行、`installFirstPartyPack` 整树落地。
4. `scripts/build-facet-cli.mjs`：dist/guides 拷 references。
5. 测试与 `openspec validate --strict` 全绿后归档。
6. 回滚：revert 技能与 manifest 版本；CLI 三处均为增量输出/复制，无数据迁移。

## Open Questions

- 无阻塞项。以下为跨簇 follow-up（不在本 change 实现）：
  1. 角色包随 tide 分发或可安装（distribution change）。
  2. tide 只读 MCP 面（让工具档能直读台账）。
  3. `--facet-harness` 的最终语义（读取或正式废弃；涉及 `scripts/tide-run-backlog.mjs` 与帮助面）。

## 对 recon 五问的裁决（2026-12-11）

1. **最小判据**：D1——三档之一的可行动答案（不空、不假称），不是环境全绿。
2. **技能分档**：D2——不分叉副本；运行时自判，`tide-onboard` 承载判据与降级；判据源 = `lib/harness-catalog.json` install 段 + 运行时探测。
3. **CLI 引导**：D3——`connect` 输出 + `doctor` 行 + 技能前置行，共用 `onboardingNextSteps` 文案。
4. **frontmatter 方言**：D4——语义只依赖 `name`/`description`；`allowed-tools` 仅提示；正文必须自足。
5. **零 ACP worker**：D5——默认内建 `dsh`（需模型键）或 `--dry-run`；无角色包如实拒绝，`--no-role` 只作显式 A/B。

## Appendix A — `tide-onboard/SKILL.md` 骨架（正文 ≤60 行）

````markdown
---
name: tide-onboard
description: 装完 tide 后第一次自检：判断当前 harness 在哪一档（命令/Bash、MCP 工具、纯对话），给出下一步命令；tide 命令找不到、换了一个 harness、或不知道从哪开始时使用。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(npx:*)
license: MIT
metadata:
  author: finddata
  version: "1.6.0"
---

# 装完先自检

## 何时用
刚装完 tide-guide、`tide` 命令报 not found、或换了一个 harness——先自检，再派发。

## 第 1 步：找入口（逐级别名，命中即停）
```bash
command -v tide  && tide --help | head -1
command -v facet && facet tide --help | head -1
npx --yes @finddatatechnology/facet tide --help | head -1
```
后续所有 `tide …` 都换成本次命中的同一前缀；三级都不通 → 跳到「第 3 步：对话档」。

## 第 2 步：体检（只读）
```bash
facet doctor
facet harness list
```
每条 ✗ 翻成「缺什么 + 下一步敲什么」，不要只贴原始输出。

## 第 3 步：按档给下一步
| 档位 | 判据 | 能做什么 | 不能做什么 |
|---|---|---|---|
| 命令档 | 第 1 步命中 | 全部：status/dispatch/ask/merge | — |
| 工具档 | 无命令面，有 MCP/工具 | 查安装与市场；台账请用户跑 `tide status --json` 贴回 | 不能声称自己跑过命令 |
| 对话档 | 无工具 | 给可复制的命令清单与看板地址 | 同上 |

## 第 4 步：第一次派发前
- 没有 ACP agent：`tide dispatch … --dry-run` 只验计划；真跑用 `--harness dsh`（内建会话线，需 `facet provider` 模型键）。
- 没有角色包：真派会被拒；`--pack <role-pack>` 或显式 `--no-role`（后者丢失实施岗约束，只作 A/B）。

## 失败了怎么办
- `tide: command not found` → 回第 1 步换前缀，不要再敲裸 `tide`。
- `facet: command not found` → `npx --yes @finddatatechnology/facet …`（需网络）。
- doctor 有 ✗ → 按它给的下一步逐条做；全 ✓ 再派发。
````

## Appendix B — `facet/cli/facet.js` 纯函数签名

```js
// 入口三级梯子：只做选择，不执行。hasTide/hasFacet 由调用方探测后注入。
export function tideEntryLadder({ hasTide = false, hasFacet = false } = {}) {
  if (hasTide) return { command: "tide", via: "tide", argsPrefix: [] };
  if (hasFacet) return { command: "facet tide", via: "facet", argsPrefix: ["tide"] };
  return { command: "npx --yes @finddatatechnology/facet tide", via: "npx", argsPrefix: ["tide"] };
}

// connect 的下一步块（人读；--json 不调用它）。
export function onboardingNextSteps({ entry } = {}) { /* 返回多行 string */ }

// doctor 的一行：ok=true 表示 tide 在 PATH；ok=null 表示咨询态（不改变退出码）。
export function doctorTideRow({ hasTide = false, hasFacet = true } = {}) {
  return hasTide
    ? { ok: true, label: "tide 入口：tide（PATH）", next: null }
    : { ok: null, label: "tide 入口：facet tide（等价；tide 不在 PATH）", next: "或 npx --yes @finddatatechnology/facet tide …" };
}

// 第一方安装落整棵树：复制 references/** 与 skill.files；返回落盘文件列表。
export function copySkillAux({ pack, skill, skillDir } = {}) { /* ... */ }
```
