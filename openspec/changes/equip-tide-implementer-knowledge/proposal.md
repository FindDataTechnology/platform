# Proposal

## Why

实施岗（tide-implementer）的职责是「在锁定分簇内逐条实现 change 的 tasks，每条完成即 commit+push」，但它的知识面只有一件技能（`tide-openspec-workflow`，OpenSpec 操作手册）与 3 个记忆工具。**本仓最贵的规矩它一条都不知道**：

**实况（本会话两天内真实发生的违规/缺陷，全部可归因于实施岗知识缺口）**：
1. `scripts/tide.test.mjs`（23 条 CLI 回归测试）**从未被 CI 跑过**——新测试写出来但不知道「新增测试必须进车道（`unit-shard.mjs` 的 UNIT_DIRS）」这条仓规，落进盲区。
2. Dockerfile facet COPY 漏 6 个模块导致镜像 crashloop——不知道「`Dockerfile` 的 COPY 是文件名白名单，新增源文件必须同步」这条家规（这是第三次复发，见记忆）。
3. 本机能跑而 CI 红（3209 URL-only webServer 假绿、esbuild `/tmp` 符号链接假绿）——不知道「本机绿 ≠ CI 绿；先查本机残留进程/符号链接」这条纪律。
4. `facet-components` 的 `dataEndpoint` 契约漂移——造 UI 时组件包在，但没有任何技能告诉它「范式件必须引用不 fork、props 见 capability-index」。
5. 跨树合并出过 `--theirs` 整文件回退事故——不知道冲突解决纪律。

这些知识**已经写好了**，散在三个地方：`AGENTS.md`（工作区规则，含「本机不跑全量测试」「多会话并发写同仓」等硬纪律）、`constraints/`（5 条硬约束）、`docs/runbooks/`（19 篇运维手册）。实施岗的 persona 与技能**一个都不指向它们**——它被要求「按 sk ills 干活」，但 skills 里没有仓规。

同时，用户已明确 story-driven-blueprint 等方向后，实施岗还必须知道**平台范式与能力域**（通过 `platform-blueprint-catalog` 落地的 catalog 三物种 + `tide-platform-map` 查询协议）——那是「造什么」的知识，本 change 补「怎么造才对」的知识，两者互补。

## What Changes

- **三件内联技能进 `tide-coding-roles` pack**（实施岗引用）：
  1. `tide-repo-discipline`：本仓开发纪律速查——测试必须进车道（`unit-shard.mjs` UNIT_DIRS/谓词）、Dockerfile COPY 白名单、本机绿≠CI 绿（先查残留进程/符号链接）、冲突解决禁 `--theirs`/`-X theirs` 整文件回退、只 add 自己文件禁 `-A/-u`、worktree 纪律。每条给「违规现象 → 正确做法 → 判据在哪」三列。
  2. `tide-constraint-reflex`：五条工作区硬约束（`constraints/*.md`）的触发反射——criteria 必须先证会在真实数据上触发、验证链必须走到真正判定的那一环、闭环必须有探针+读者、抓取必须走爬虫平台、单包单任务。每条给「什么时候会踩 → 看到什么信号 → 停手做什么」。
  3. `tide-components-contract`：facet-components 范式件的使用契约——造 UI 前读 `capability-index.json` 选组件、按 schema 写配置、`dataEndpoint` 类虚标字段以 src 为准、**不许 fork/手搓 table/card**、宿主只注入 CSS 变量。与 `tide-platform-map`（查什么有可拼）互补：本技能管「用对姿势」。
- **persona 补指引**：实施岗 persona 加一条「开工前必读 resources.skills 中 repo-discipline 与 constraint-reflex；做 UI 任务必读 components-contract」，并把「阻塞处理」里的五类信号与 constraint-reflex 的触发信号对齐。
- **工具面不变**（实施岗不需要新 MCP：这些纪律是「读+判断」而非「调工具」；`facet-cli` 的执行能力由 harness 的 Bash 承担）。
- **验收含真跑**：实施岗跑一轮真任务，产出中可见至少一处纪律生效（如新测试确实进了车道、或提交前查了残留进程），notes 留证据。

## Capabilities

### New Capabilities

- `tide-implementer-knowledge`: 实施岗的仓规/约束/范式件三层知识面——三件内联技能的内容契约、persona 指引、与既有文档（AGENTS.md/constraints/runbooks）的单源关系（技能是索引与反射，不复制正文）。

### Modified Capabilities

（无——`tide-coding-fleet` 的岗位编制与拓扑不动。）

## Impact

- **fleet-packs 仓**（`tide/tide-coding-roles/manifest.json`）：+3 内联技能；implementer `resources.skills` 引用三件；persona 补开工前置与阻塞信号对齐。**注意与 `equip-tide-proposer-recon`（在途，同文件加三件 proposer 技能）和 `platform-blueprint-catalog`（在途，同文件加 tide-platform-map）的合并顺序**：三者都改同一 manifest 的 skills[]，实施时按序合并（先落者先入库，后者在其上追加），或本 change 排在其后。
- **单源关系**：三个技能正文是**索引+反射表**，具体规则以 `AGENTS.md`/`constraints/*.md`/`docs/runbooks/*.md` 为权威；技能里的每条规则 MUST 给出源文件指针，MUST NOT 复制正文（防第二份真源漂移——本仓已有「根副本=正本+出处行」的既有纪律可循）。
- **与 equip-proposer-recon 的关系**：那批技能是 proposer 的「找缺口」知识；本 change 是 implementer 的「别踩坑」知识。两者同 pack、不同岗，skills[] 追加式合并零内容冲突。
- **与 tide-platform-map 的关系**：platform-map 教「平台有什么可拼」（catalog/domains/组件清单），本 change 教「用范式件时的正确姿势」（不 fork、props 契约、CSS 变量）。互补不重叠。
- **Non-goals**：不给实施岗加新 MCP；不复制 AGENTS.md/constraints 正文进技能（只做索引+反射）；不改 toolFace=code 的既有语义；不动 proposer/其他岗的技能。
- **风险**：AGENTS.md 会随仓库演进——技能里的「出处行」可能指向被移动的章节。缓解：技能只引文件名+章节标题（不引行号），并在验收里跑一次指针有效性检查（grep 每个指针的标题存在）。
