# Design: add-tide-harness-usage-skill

## Context

tide 的用法知识现在分三层：六份 `SKILL.md`（人读面）、五份 `references/`（agent 判读面）、
以及协调岗的事故记忆。第三层不可分发——2026-12-13 凌晨的四连卡（豆包 30s 启动握手超时、
claude `--model` 被 settings 压掉、prompt 要求调豆包没有的 MCP、跨 harness `--resume` 接不上）
全部只写在聊天与临时 worktree 里。蓝图为这条能力立了故事
`us-tide-harness-usage-skill`（O9，A1/A2/A3），本 change 把它落成随包工件与机检闸。

约束（实测）：
- `scripts/tide.test.mjs` 钉死技能面：`LIMITS`（ask 30 / status 45 / merge 60 / dispatch 60 /
  pack-change 60 / onboard 45）、`BLACKLIST`（内部术语）、`REFERENCES`/`NO_REFERENCES` 三表必须
  覆盖同一批技能；正文实测 ask 30、status 45、merge 60 —— 三条零余量。
- `tide-onboard` 在 `NO_REFERENCES` 里，闸的判据是「正文出现 `references/` 子串即悬空指针」。
- 合法 harness 名不是常量：`LOCAL_ACP_HARNESSES`（`server/acp-local-harnesses.js`）当前两台，
  `CHAT_DEFAULT_HARNESS` 与 acp 别名在 `facet/cli/facet.js`。

## Goals / Non-goals

**Goals**：矩阵与一页式入口技能随 tide-guide 分发；矩阵的覆盖与红线可机检、可负向自证；
六份既有技能都能把人指到矩阵；包版本与安装副本可无损落地。

**Non-goals**：不改 `facet chat --harness` 的解析逻辑；不新增 harness；不在本 change 真跑豆包
回合（A2 为 env-gated 卡）；不改 fleet-packs 角色包；不把矩阵复制进每个技能。

## Decisions

### D1 新技能 `tide-harness-usage`，不并入 `tide-onboard`

- **职责不同**：onboard 回答「我在哪一档（命令/工具/对话）」，新技能回答「用哪个 harness、
  哪个模型、首回合怎么发、断了怎么续」。前者是装完自检，后者是每回合的操作口径。
- **预算不同**：onboard 正文 36/45 行，塞进四值表 + 豆包模板 + 续跑口径必然超预算；它还会
  丢掉「一页自检」的形态。
- **触发面不同**：manifest 的 `description` 是 harness 索引技能的键。新技能的触发词
  （在 harness 里用 tide / 豆包启动超时 / 跨 harness 续跑）与 onboard（装完/换 harness/不知道
  从哪开始）不重合，分开才能被正确召回。
- **代价**：包版本 1.6.0 → 1.7.0，安装副本要重物化（`--fix` 或发版后 `facet connect`）。

### D2 矩阵留在 `tide-dispatch/references/harness-matrix.md`（草稿原位）

- 「选哪个 harness 跑 worker」是 **dispatch 决策**，矩阵与 `dispatch-internals.md` 同目录，
  agent 读 dispatch 技能时天然可达。
- **单一真源**：新技能不复制矩阵，只在 `references/usage-internals.md` 里放「tide 用法事实总表」
  并指向矩阵；复制会让两份表格在下次实测后漂移。
- 六份 `SKILL.md` 的指针**追加在既有尾行**（`内部判定/flag 全表见 references/…（agent 用）`），
  零余量的 ask/status/merge 因此不新增行。`tide-onboard` 无 `references/` 目录且闸禁
  `references/` 子串，措辞写成「同包 `tide-dispatch` 的 `harness-matrix.md`」——不含斜杠路径。

### D3 合法 harness 名派生，不硬编码

派生式：`{CHAT_DEFAULT_HARNESS} ∪ {acp 别名} ∪ Object.keys(LOCAL_ACP_HARNESSES)`。
`CHAT_DEFAULT_HARNESS` 与别名从 `facet/cli/facet.js` 文本提取（`const CHAT_DEFAULT_HARNESS = "…"`
与 `acpHarnesses = new Set(["…"` 两处），`LOCAL_ACP_HARNESSES` 直接 import 服务端模块。

- **为什么不硬编码四个名字**：矩阵手抄的四个名字会在「加第三台 ACP harness」时静默过期，
  而闸仍绿——这正是本 change 要消灭的失败模式。
- **为什么不用 `facet harness list`**：它列「本机装了什么」，不是「chat 接受什么」
  （矩阵 §一已把这条差异写成事实）。
- **派生失败 = rc 2**：源码形状变了（正则提不到）时闸必须「判不出」，不得 0。提取函数与错误
  信息点名文件与期望形状，维护者一次就能改对。

### D4 闸形态：`--self-test` + unit 测试 + CI 两步

- `check-tide-usage-matrix.mjs` 是纯判定函数 + CLI：
  `--matrix/--skills/--catalog` 可注入夹具路径，`--self-test` 在 tmpdir 造夹具跑同一判定。
- **负向自证**（缺一不可）：基线绿；删 `doubao` 行 → 红点名 doubao；删
  `ACP_STARTUP_TIMEOUT_MS=120000` → 红；删 fable 红线句 → 红；删某个 `SKILL.md` 的矩阵引用 →
  红点名该技能；把 `LOCAL_ACP_HARNESSES` 注入三台（多 `kimi`）→ 红点名 kimi（证明集合是派生的，
  不是字面量）。
- `scripts/test-check-tide-usage-matrix.mjs` 把同一组 case 钉进 unit 车道（`scripts/test-*.mjs`
  自动入集，不需要注册分片表），另测提取函数在源码形状变化时返回 null（rc 2）。
- CI：gates job 两步，先 `--self-test` 再真树判——与 `check-contract-constants` /
  `check-migrations` 的既有惯例一致（先自证闸有效，再判真实树）。

### D5 跨仓角色包（fleet-packs `tide-coding-roles`）本轮不做

- 实测该包 `agents[]` 只有 `tide-dispatch`（**没有 `tide-onboard` agent**），
  `tide-dispatch.resources.skills = ["tide-openspec-workflow"]`。新技能在 **tide-guide** 包里，
  跨包引用要把正文引渡进角色包 `skills[]` 并重铸 `manifest.json`——那是 `tide-pack-change`
  流程（template.json → cast --check → 真铸 → 双闸），不是一次文件追加。
- **单仓计划契约**：`scripts/tide-run-backlog.mjs:2259` 明确拒绝 `tasks.yaml` 与 `--repos`
  跨仓成对组合；把 fleet-packs 卡混进本波会让本 change 无法按单仓结算。
- **后续路径**：若 conductor 人格需要携带该技能，在 fleet-packs 仓另立 change（同
  `add-tide-norm-injection` 的跨仓分工），本 change 的矩阵与入口技能已经覆盖「人/任意 harness」
  这一层，不阻塞 A1/A3。

### D6 A2 真跑作为 env-gated 验证卡

蓝图 A2 要求「按豆包模板原样执行 → 探活 DOUBAO_OK → 正式回合产出白名单文件 → 台账 settle →
无 fable」。本轮机器 8GB 且明令禁止真派，故 A2 落 `cls: env-gated` 的 2.3 卡：
证据落 `notes/`（`DOUBAO_OK`、`ACP_STARTUP_TIMEOUT_MS=120000`、无 `model fable`），
由后续有登录态与余量的波次结算。代码面可闭环的 A1（闸/负向自证）与 A3（条款 grep）放 codeable 卡。

## Risks / Trade-offs

| 风险 | 影响 | 缓解 |
|---|---|---|
| `facet/cli/facet.js` 或 `acp-local-harnesses.js` 形状变化 | 闸 rc=2，CI 红 | fail-closed 是设计；提取函数单测钉住当前形状，错误信息点名文件与期望 |
| 行数预算零余量 | 加一行即红 | D2 的尾行追加；review 卡跑 `tide.test.mjs` 复核 |
| 安装副本漂移（home 仍 1.6.0） | 用户读到旧技能 | 卡片用临时目录 `--fix` 证明可无损落地；真实副本由发布前 `--fix`/`connect` 同步，不写 home |
| 矩阵内容时效 | 陷阱句过期但闸仍绿 | 矩阵每节带代码锚点（文件:行）与实测日期；review 卡要求逐条对锚点，闸只保证覆盖与红线存在 |
| 新技能被当「重复文档」删掉 | 触发面丢失 | manifest + `tide.test.mjs` 三表 + 闸的「每个技能引用矩阵」三处同时红 |

## Migration

- 包版本 1.6.0 → 1.7.0；七份 `SKILL.md` frontmatter 同版。
- 无数据迁移、无 API 变更、无正式规格层改动（新 capability 在归档时 sync）。
- 回滚：删新技能目录并从 manifest 撤条目、版本回 1.6.0；矩阵与指针可独立保留（它们不改变命令行为）。
