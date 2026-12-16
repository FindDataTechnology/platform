# Design: add-tide-norm-injection

## Context

- 词汇与约束的**内容**已经存在（根 `CONTEXT.md` Language 节、`paas-tide/CONTEXT.md` Language 节、
  `finddata/constraints/*.md` ×5、`AGENTS.md`），缺的是让 tide worker 默认携带它们的通道，
  以及一份能抓住「persona 抄了一条、源文件已经变了」的闸。
- 注入通道在 `facet/cli/facet.js::buildPackSystemPrompt`（`PACK_PROMPT_SKILL_BUDGET=24_000`
  字符/session，超预算的技能只给路径不给正文，见 facet.js:6223）。技能正文越大，越可能被
  预算挤成路径——所以承载技能的正文必须小（≤2.5k），且**不许**把 constraints 全文抄进来。
- 物化通道在 `agent-runner/compose-acp.js`：persona 落 instructionsFile、skills 落 skillsDir；
  `doubao` 的 catalog 记录没有 install 面（`install: null`），物化结果为 `unmapped`，
  规范进不了磁盘，只能经 `--runner facet` 的 ACP systemPrompt 通道到模型。

## Goals / Non-Goals

- Goal：四岗默认携带「词汇对 + 技术规范触发表 + 判据命令」。
- Goal：一条可进 CI 的漂移闸，四组对拍（role 集合 / 约束数 / 注入岗位 / 词汇对）。
- Non-goal：不在本仓造第二份规范正文（词汇对内联是**受闸约束的副本**，闸红即刷新）。
- Non-goal：不改造 doubao 的物化能力（上游缺 install 面，本 change 只诚实标注）。
- Non-goal：不动 `finddata/constraints/` 与根 `CONTEXT.md`（非本仓工件）。

## Decisions

### D1 词汇规范内联、技术规范指针 —— 两种形态而不是一种

词汇对是**短、稳定、判定型**的内容（一小段正名/_Avoid_），内联成本低，且 worker 无工具面
也能读；技术规范是**长、易变、分仓**的，内联必漂。所以：词汇节内联 + 闸对拍；技术节保持
指针 + 每条给判据命令 + 源缺失时报 BLOCKED。这与 `tide-implementer-knowledge` 既有 spec
的「索引不复制正文」不冲突——那条约束的是技术规范正文。

### D2 注入四岗，不注入 dispatcher / steward

- implementer：写代码、写日志与 UI 文案 → 要词汇；按 constraints 干活 → 要技术规范。
- reviewer：判词汇违例是新增职责（spec delta `tide-review-role`）。
- verifier：产物是 notes 与结论，措辞进入证据链。
- proposer：写 proposal/spec delta，词汇与判据纪律直接决定 change 质量。
- dispatcher：调账与派发，不产产品文案；steward：合并与归档，判断面在别的岗位。
  两岗若被塞入，预算被吃且不产生判据收益。

### D3 承载技能正文 ≤2.5k 字符，按岗位预算核算

当前各岗已声明技能正文（pack manifest 实测）：

| 岗 | 已声明技能正文合计 | +2.5k 后 |
|---|---|---|
| tide-implementer | 3 645+2 398+2 080+1 976+2 398 = 12 497 | ~15.0k |
| tide-reviewer | 3 645+5 143+11 490 = 20 278 | ~22.8k |
| tide-verifier | 3 645 | ~6.1k |
| tide-proposer | 3 645+1 214+1 633+1 839+2 398+2 927 = 13 656 | ~16.2k |

四岗均 ≤24k；reviewer 余量最小（~1.2k），所以承载技能压到 2.5k 上限后仍须在 tasks 里
逐岗打印实际注入字数（`buildPackSystemPrompt` 可纯函数调用，无需真会话）。

### D4 漂移闸形态：照抄 verify-tide-pack-facts，但不抄它的硬编码根

`scripts/verify-tide-pack-facts.mjs` 默认根是本机绝对路径的 fleet-packs checkout（已在
`scripts/no-workspace-absolute-baseline.txt:27` 豁免），且**未进任何 workflow**。新闸：

- 根解析顺序：`--pack`/`FLEET_PACKS_ROOT` → `<repo>/../fleet-packs` → `TIDE_PACK_DIR`（CI 检出位）。
- 所有比对走 pack **manifest**（铸造产物）而不是 template——manifest 是运行时真身；
  template↔manifest 的漂移已由 `cast_fleet_template.py --check` 负责，本闸不重复判。
- 约束数解析 `<repo>/../constraints/*.md`，同样允许 `FIND_DATA_ROOT` 覆盖。
- 四组各自独立出结论，**逐组点名**；组 2 找不到 constraints 目录时 rc=2（环境错误），
  不折成绿。
- 负向自证放 `scripts/test-check-tide-norm-drift.mjs`（unit 车道，`test-*.mjs` 谓词已覆盖）：
  每个组各一条「注入违规 → 红 / 还原 → 绿」夹具，用临时目录造 pack/constraints 副本。

### D5 CI 接入：gates job 加一步，缺检出明说跳过

照抄 `.github/workflows/ci.yml:466-477` 的 `Skill pointer validity` 口径：先 `--self-test`，
再判真 pack；pack 不在 runner 上 → `::warning` + rc=0。**不许**为了让 CI 绿而把闸改成
「找不到就略过四组」——真 pack 在时任何一组红都必须 rc=1。

### D6 planner 漂移的处置边界

`ROLE_AGENTS.planner → tide-planner` 在 paas 侧、pack 无该 agent。本 change 只让闸**判红**
（事实已有），不替在途 change `tide-blueprint-change-impact` 做处置决策：加 agent（改 pack）
或删映射（改 paas）都可能，由先落者决定。闸红是预期行为，修法在各自的 tasks 里选择。

### D7 跨仓派发的真实形状（实测，不假设）

`tide-run-backlog.mjs` 的 plan 路径**固定** `repo: repoRoot`（:2337），tasks.yaml 里写的
`repo:` 字段被解析但**不进入任何卡**（全文件 grep `spec.repo` 零命中）；且 plan 与
`--repos` 组合会直接 exit 2（:2262）。因此「一张 tasks.yaml 卡跨仓写 fleet-packs」在当前
实现里**不成立**。诚实形态（本 change 采用）：

- pack 侧卡（1.2）跑在 paas worktree，白名单含 `../fleet-packs/tide/...` 与 change 的
  `notes/`；worker 在同机 sibling 检出里改 pack 并 `git -C` 提交（FLEET_PACKS_ROOT 或
  `../fleet-packs` 解析），**并把 fleet-packs 提交 sha 写进本 change 的 notes/ 文件**——
  这张卡在 paas worktree 的可观测交付就是该 note（convergence 探针只看 run worktree，
  `fleet-packs` 是另一个 git 仓，其变更天然不在 changedFiles 里）。
- 卡验收的 `command-succeeds` 用 `sh -c` 探 pack 检出（`cast --check`、闸真跑），
  检出缺失时命令失败 → 判据 red（不折成 unknown 谎报）。
- 若主人要严格「一仓一卡」，1.2 可改由 fleet-packs 侧人工/steward 执行，note 仍为交付；
  本 change 不假设那条更重的路。

## Risks

| 风险 | 处置 |
|---|---|
| 词汇对副本随根 CONTEXT 演进漂移 | 闸组 4 逐项对拍；刷新成本 = 重抄技能一节 |
| 24k 预算把承载技能挤成路径 | D3 逐岗打印实际字符数；超出即红 |
| `doubao`（bare layout）上规范不可见 | 诚实标注 + env-gated 真跑卡；MUST NOT 写成 pass |
| 闸在 CI 上因 pack 缺检出恒跳过 | runner 自带 `--self-test` 四组负向夹具，红绿不依赖真 pack |
| planner 漂移使闸长期红 | 在途 change 择一处置；闸红期间 CI gates job 会红——那就是要暴露的事实，不豁免 |

## Migration

无数据迁移。落地顺序建议：1.1（闸+夹具）→ 1.2（pack 改动，含 4→5 修复）→ 1.3（CI step）→
1.4（review）→ 1.5（env-gated 真跑）。1.1 的验收只跑夹具，不跑真 pack（1.2 落地前真 pack
必红——这是设计的预期中间态）。
