# tide-harness-usage Specification

## Purpose
「你等待的时候仔细看下 tide 的用法，然后做一套 tide 的在 ai harness 里用的 skill 吧， 走 tide 流程实现吧」「这其实是一个 userstory 对吧」。

## Requirements

### Requirement: 随包 harness 用法矩阵是唯一真源且覆盖每个合法 harness 名

`packs/tide-guide/skills/tide-dispatch/references/harness-matrix.md` SHALL 是「在 AI harness 里
驱动 tide」的唯一矩阵真源。它 SHALL 为 `facet chat --harness` 的每个合法 harness 名各给一行，
合法集合 MUST 由代码派生——`server/acp-local-harnesses.js` 的 `LOCAL_ACP_HARNESSES`、
`facet/cli/facet.js` 的 `CHAT_DEFAULT_HARNESS` 与 acp 别名——MUST NOT 在闸里手抄一份名字清单。
矩阵 MUST 说明 `facet harness list`（本机装了什么）与「chat 接受什么」不是同一张表。

#### Scenario: 真实树的覆盖集合

- **WHEN** 在仓根运行 `node scripts/check-tide-usage-matrix.mjs`
- **THEN** rc=0，输出逐名列出 `dsh`/`acp`/`claude`/`doubao` 四行，且这些名字来自派生集合
  （命令输出同时打印 `derived from LOCAL_ACP_HARNESSES (2) + CHAT_DEFAULT_HARNESS + acp alias`）

#### Scenario: 多一台 ACP harness 未覆盖即红

- **WHEN** 以夹具注入 `LOCAL_ACP_HARNESSES = {doubao, claude, kimi}`（矩阵仍只有四行）再判
- **THEN** rc=1 且输出点名 `kimi`，证明覆盖判据读的是派生集合而不是字面量

#### Scenario: 派生源形状变化时必须判不出

- **WHEN** 夹具里的 `facet/cli/facet.js` 删掉 `const CHAT_DEFAULT_HARNESS = "…"` 一行再判
- **THEN** rc=2，输出说明「无法从 facet.js 提取 CHAT_DEFAULT_HARNESS」，MUST NOT 返回 0

### Requirement: 豆包首回合模板含启动宽窗与探活

矩阵 SHALL 给出可原样执行的豆包模板，MUST 含 `ACP_STARTUP_TIMEOUT_MS=120000` 与
「先 1 行探活（`Reply with exactly: OK`）再发正式 prompt」两步；模板 MUST 写短模型名
（如 `deepseek-v4.1-flash`，由 `DOUBAO_MODEL_ALIASES` 映射）。模板 MUST 说明默认 30s 看门狗
来自 `agent-runner/harness/acp.js` 的 `ACP_STARTUP_TIMEOUT_MS_DEFAULT`，8GB 多 lane 下会超时。

#### Scenario: 删掉启动宽窗句即红

- **WHEN** 夹具矩阵删掉含 `ACP_STARTUP_TIMEOUT_MS=120000` 的行再判
- **THEN** rc=1，输出点名「豆包模板缺 ACP_STARTUP_TIMEOUT_MS=120000」

#### Scenario: 模板可被原样执行

- **WHEN** 在本机 doubao 登录态可用时，按矩阵模板（含 `ACP_STARTUP_TIMEOUT_MS=120000`）先发
  `Reply with exactly: OK`，再发一个写文件的正式 prompt
- **THEN** 探活回 `DOUBAO_OK`；正式回合产出白名单内文件；`task_events` 含该回合 settle 事件；
  全过程模型解析不出现 fable

### Requirement: fable 模型红线是矩阵的硬内容

矩阵 SHALL 含一句可机检的红线「fable 禁止用于 worker 回合」，并 SHALL 说明 claude 的
`--model` 会被 `~/.claude/settings.json` 压掉（解析序 `credential.model || requestedModel`，
`facet/cli/facet.js`），换模型要走网关别名而不是换 flag。

#### Scenario: 删掉红线句即红

- **WHEN** 夹具矩阵删掉含「fable 禁止用于 worker」的行再判
- **THEN** rc=1，输出点名「fable 红线句缺失」

#### Scenario: 派发前自查

- **WHEN** 一个候选派发命令里的模型名解析到 fable（如 claude settings 的 `model: fable`）
- **THEN** 技能要求停手：换网关别名（如 `deepseek-flash`）或改用豆包，MUST NOT 直接派发

### Requirement: 每个 tide 技能的 SKILL.md 引用矩阵且不破坏人读面契约

`packs/tide-guide/skills/tide-*/SKILL.md` 每个正文 SHALL 含 `harness-matrix.md` 引用；
`tide-onboard` 与 `tide-dispatch` SHALL 标为「必读」。引用 MUST 追加在既有行而非新增行
（ask 30 / status 45 / merge 60 行预算零余量），且 MUST NOT 触发 `scripts/tide.test.mjs` 的
`NO_REFERENCES` 悬空指针断言（`tide-onboard` 正文不得出现 `references/` 子串）。

#### Scenario: 七个技能全部引用

- **WHEN** 扫描 `packs/tide-guide/skills/*/SKILL.md`
- **THEN** 每个文件的正文都含 `harness-matrix.md`

#### Scenario: 删掉一个技能的指针即红

- **WHEN** 夹具复制技能树后删掉 `tide-status/SKILL.md` 里的 `harness-matrix.md` 再判
- **THEN** rc=1 且输出点名 `tide-status`

#### Scenario: 行数预算与三表覆盖

- **WHEN** 运行 `node --test scripts/tide.test.mjs`
- **THEN** 七个技能全部在各自行数预算内；新技能 `tide-harness-usage` 同时出现在
  `LIMITS`/`REFERENCES`/`need` 三表；`tide-onboard` 仍无 `references/` 目录且无悬空指针

### Requirement: 一页式入口技能与用法事实总表

包 SHALL 新增 `tide-harness-usage` 技能并进 `manifest.skills[]` 与 `i18n.en.skills`；
包 `version` SHALL 抬到 `1.7.0`，七份 `SKILL.md` 的 `metadata.version` MUST 与 manifest 同版。
该技能的 `references/usage-internals.md` SHALL 汇总六个既有技能散落的用法事实：
dispatch 退出码 `0/1/2/3/4` 的含义、`--fleet` 并行 lane 语义、`--repos` 跨仓成对、
`--pack` 绑定（绑包必走 facet runner）、`--dry-run`（建波次 + 报计划 + 关波次、不留 open 波次）、
以及 `--harness` 在 `tide dispatch`（agent 名）与 `tide ask`/`facet chat`（运行线 dsh|acp）的归属差异。

#### Scenario: manifest 与新技能一致

- **WHEN** 读 `packs/tide-guide/manifest.json`
- **THEN** `version=1.7.0`，`skills[]` 含 `tide-harness-usage`，`i18n.en.skills["tide-harness-usage"]`
  有 description；七个 `SKILL.md` 的 frontmatter version 都是 `1.7.0`

#### Scenario: 用法事实总表可逐条命中

- **WHEN** 在 `references/usage-internals.md` 上逐条 `grep`：`退出码`、`--fleet`、`--repos`、
  `--pack`、`--dry-run`、`--harness`
- **THEN** 六个词各至少命中一次

#### Scenario: 安装副本可无损落地

- **WHEN** 以临时目录为 installed 运行 `node scripts/check-tide-skill-sync.mjs --installed "$d" --fix`
  后再运行同命令（不带 `--fix`）
- **THEN** 第二次 rc=0，七个技能（含 `references/**`）逐文件一致

### Requirement: 机检闸挂 CI 且负向自证必红

`scripts/check-tide-usage-matrix.mjs` SHALL 支持 `--self-test`：基线夹具绿，
且至少覆盖五条负例（删 harness 行 / 删启动宽窗 / 删 fable 红线 / 删技能指针 / 注入第三台
ACP harness）——每条 MUST 在对应夹具上 rc=1 并点名对象。CI 的 gates job SHALL 先跑
`--self-test` 再判真实树；`scripts/test-check-tide-usage-matrix.mjs` SHALL 在 unit 车道跑
同一组负例与提取函数单测。

#### Scenario: self-test 自证闸有效

- **WHEN** 运行 `node scripts/check-tide-usage-matrix.mjs --self-test`
- **THEN** rc=0，输出逐 case 的 `ok`（至少五条负例），且每条负例的 rc 为 1

#### Scenario: 期望反转即 self-test 红

- **WHEN** 把 self-test 里任一条负例的期望从「红」改成「绿」（夹具不变）
- **THEN** self-test rc=1 并指出该 case 名——证明它测的是判定器，不是恒真断言

#### Scenario: CI 接线可查

- **WHEN** 读 `.github/workflows/ci.yml` 的 gates job
- **THEN** 存在 `node scripts/check-tide-usage-matrix.mjs --self-test` 与
  `node scripts/check-tide-usage-matrix.mjs` 两步

#### Scenario: unit 车道覆盖

- **WHEN** 运行 `node --test scripts/test-check-tide-usage-matrix.mjs`
- **THEN** 全绿，且用例名里含「删 doubao 行必红」与「派生集合含 kimi 必红」
