---
stories: [us-tide-harness-usage-skill]
---
# Proposal: add-tide-harness-usage-skill

## Why（用户 12-13 原话）

「你等待的时候仔细看下 tide 的用法，然后做一套 tide 的在 ai harness 里用的 skill 吧，
走 tide 流程实现吧」「这其实是一个 userstory 对吧」。

**复核事实**（对 `origin/main` = `46269d738ad56bbbce7650e0ffdf1759c1459592`，2026-12-13 02:4x 取；
本地树 `tide/proposer-norms-assign@149754ad5`）：

1. **用法知识没有随包落地。** 本 change 前 `packs/tide-guide/` 只有六份 `SKILL.md` 与五份
   `references/`；`git grep -c "harness-matrix" origin/main -- packs/tide-guide` = **0**，
   `ACP_STARTUP_TIMEOUT_MS` = **0**，`fable` = **0**。六份技能里能查到的 harness 事实只有三处零散句：
   `tide-dispatch/SKILL.md:39`（`--harness doubao|claude` 是 agent 名、`--facet-harness` 驱动不读）、
   `tide-ask/SKILL.md:32`（ask 的 `--harness` 是运行线 dsh|acp）、`tide-onboard/SKILL.md:39`
   （无 worker 时用 `--harness dsh`）。**「facet chat 接受哪几个 `--harness` 值」「30s 启动握手」
   「claude 的 `--model` 被 settings 压掉」「跨 harness `--resume` 接不上」不在任何一份技能里。**
2. **矩阵草稿存在，但不在任何提交里。** 协调岗 2026-12-13 凌晨把实测矩阵写在 `paas-tide`
   工作树的 `packs/tide-guide/skills/tide-dispatch/references/harness-matrix.md`；
   `git -C ../paas-tide status --short` 显示 `??`（untracked），
   `git cat-file -e origin/main:packs/tide-guide/skills/tide-dispatch/references/harness-matrix.md`
   失败。**草稿没有机检、没有入库，任何人 clone 都拿不到。** 本 change 把它升为受检工件，
   基线副本收在 `notes/harness-matrix-draft.md`。
3. **合法 harness 名是可派生的，不是四个字面量。** `facet/cli/facet.js:5929`
   `CHAT_DEFAULT_HARNESS = "dsh"`；`:6715` 的兜底别名集是 `new Set(["acp", "claude"])`，
   `:6718` 起 `new Set(["acp", ...Object.keys(LOCAL_ACP_HARNESSES)])`；服务端
   `server/acp-local-harnesses.js` 现只有 `doubao`/`claude` 两台。四值 = {dsh, acp, doubao, claude}
   是**代码的当前投影**；矩阵若手抄四个名字，明天加第三台 ACP harness 就漂移。这正是闸必须派生的理由。
4. **启动握手有默认期限，且这台机器会撞上。** `agent-runner/harness/acp.js:87`
   `ACP_STARTUP_TIMEOUT_MS_DEFAULT = 30_000`，`:94` 允许 `ACP_STARTUP_TIMEOUT_MS` 覆盖；
   协调岗 2026-12-13 实测 8GB + 多 lane 下豆包 CLI 启动 45s+，默认值在握手阶段即报
   `ACP initialize timed out after 30000ms`。**这条事实只活在事故记忆里，没有进随包技能。**
5. **豆包没有 MCP 通道，prompt 里要求调 MCP 必然空转。** `lib/harness-catalog.json` 的 doubao
   条目 `install` 为空（实测 `undefined`）；`agent-runner/compose-acp.js:132` 把 `mcpServers`
   记进 `unmapped`。矩阵的「prompt 里不许要求它调 MCP」不是偏好，是这一行代码的推论。
6. **技能面有人读契约，且三条预算已零余量。** `scripts/tide.test.mjs`（经 `scripts/test-tide.mjs`
   shim 进 unit 车道）钉死六技能 `1.6.0`、行数预算（ask 30 / status 45 / merge 60 / dispatch 60 /
   pack-change 60 / onboard 45）与内部术语黑名单。实测正文行数：**ask 30、status 45、merge 60
   ——三条零余量**，所以矩阵指针只能追加在既有尾行，不能给每份技能各加一行。

**边界（不重叠）**：既有 `tide-facet-harness-compat-matrix` 规格
（`openspec/specs/tide-facet-harness-compat-matrix/spec.md`）管 `facet install --target` 的
**13 个安装目标**（配置文件、MCP approve、模型键写入）；本条管 `facet chat --harness` 的
**执行路径**（4 个合法名、凭证、启动期限、会话续跑）与「tide 怎么被驱动」。
两者一个在装机面、一个在跑回合面，不改同一条 Requirement。

## What Changes

1. **新增一页式入口技能 `skills/tide-harness-usage/`**：`SKILL.md`（≤60 行，何时用 → 我在哪个
   harness → 首回合模板 → 凭证/模型 → 断了怎么续 → 失败怎么办）+ `references/usage-internals.md`
   （六个既有技能散落的用法事实总表：dispatch 退出码 0/1/2/3/4、`--fleet` 并发、`--repos` 跨仓成对、
   `--pack` 绑定、`--dry-run` 语义、dispatch 与 ask/chat 的 `--harness` 归属差异）。
2. **矩阵从草稿升为受检工件**：`tide-dispatch/references/harness-matrix.md` 保留原位（选哪个
   harness 跑 worker 是 dispatch 决策），内容为四值表 + 两个凭证陷阱 + 豆包模板
   （`ACP_STARTUP_TIMEOUT_MS=120000` + 先 1 行探活）+ 跨 harness 续跑（replay/handoff，不用
   `--resume`）+ 卡死三态（在思考/已死未结算/未死未动）+ fable 红线。单一真源，不在新技能下复制。
3. **六份既有 `SKILL.md` 各追加矩阵指针**：尾行追加（保住零余量预算）；`tide-onboard` 与
   `tide-dispatch` 标「必读」；`tide-onboard` 无 `references/` 目录，措辞不得含 `references/`
   子串（`tide.test.mjs` 的 `NO_REFERENCES` 断言禁它）。
4. **新增机检闸 `scripts/check-tide-usage-matrix.mjs`**：合法 harness 名从
   `LOCAL_ACP_HARNESSES` + `CHAT_DEFAULT_HARNESS` + acp 别名派生（不硬编码）；判矩阵覆盖每个名、
   豆包模板含启动宽窗、fable 红线句存在、每个 `tide-*/SKILL.md` 引用矩阵；带 `--self-test`
   负向自证（删一行必红）。配 `scripts/test-check-tide-usage-matrix.mjs` 进 unit 车道。
5. **CI 接线**：`.github/workflows/ci.yml` 的 gates job 增两步——先 `--self-test` 再判真实树
   （照抄 contract-constants 等闸的既有惯例）。
6. **包版本 1.6.0 → 1.7.0**：`manifest.skills[]` 与 `i18n.en.skills` 增 `tide-harness-usage`；
   七份 `SKILL.md` frontmatter 同版；README 的树与版本约定同步；`scripts/tide.test.mjs` 的
   LIMITS/REFERENCES/need 三表收录新技能，版本断言改 1.7.0。

## Stories

- `us-tide-harness-usage-skill` — 任何 AI harness 会话按随包 skill 就能正确驱动 tide。
  本 change 兑现 **A1**（矩阵闸 rc=0；删 doubao 行/删启动超时句必红）、**A2**（按豆包模板
  原样执行：探活成功、正式回合交白名单文件、台账有 settle、无 fable——落 `cls: env-gated`
  验证卡）、**A3**（「prompt 里不许要求它调 MCP」条款可被 grep；改写版回合有真实输出）。

## Capabilities

### New Capabilities

- `tide-harness-usage`: 在 AI harness 里驱动 tide 的用法契约——随包矩阵覆盖每个 facet chat
  合法 harness 名、首回合模板含启动宽窗与探活、fable 模型红线、跨 harness 续跑口径，以及把
  这些做成可负向自证的机检闸。

### Modified Capabilities

（无。既有 `tide-facet-harness-compat-matrix` 管安装目标面，本条管执行路径面，不改其 Requirement。）

## Impact

- **本仓（paas-tide）**：
  - `packs/tide-guide/skills/tide-dispatch/references/harness-matrix.md`（新，受检）
  - `packs/tide-guide/skills/tide-harness-usage/{SKILL.md,references/usage-internals.md}`（新）
  - `packs/tide-guide/skills/{tide-onboard,tide-dispatch,tide-status,tide-ask,tide-merge,tide-pack-change}/SKILL.md`（尾行指针 + 版本）
  - `packs/tide-guide/{manifest.json,README.md}`
  - `scripts/check-tide-usage-matrix.mjs`（新）、`scripts/test-check-tide-usage-matrix.mjs`（新）、
    `scripts/tide.test.mjs`（技能面三表 + 版本）
  - `.github/workflows/ci.yml`（gates job 两步）
- **不改**：facet CLI / server / agent-runner 的任何代码；`openspec/specs/` 正式规格层（只新增 delta）；
  fleet-packs 角色包（design D5 写理由与后续路径）。
- **远端 main** = `46269d738`（写进 notes 供审核岗复现）。
- **发布面**：包版本 1.7.0 后，安装副本经 `check-tide-skill-sync.mjs --fix` 或发版后的
  `facet connect` 物化；本 change 只用临时目录证明「可无损落地」，不写用户 home。
