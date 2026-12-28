---
stories:
  - us-h-recruiter-choose-path
---

# career 故事证据：招聘方按自己手上的资源选择招聘方式

## Stories

- us-h-recruiter-choose-path

## Why

career 蓝图里 `us-h-recruiter-choose-path` 已是 ready，检查器口径下它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 `acceptance.yaml` 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

该故事的实现此前已落地（`lib/recruiter-path-guide.js` 纯函数内核、`scripts/recruiter-path.mjs` CLI、`lib/recruiter-path-guide.test.mjs` 单测，以及 `scripts/test-career-stories.mjs` 里两条真跑 CLI 的场景探针），本包不重复大规模实现，只做证据收口：核验现有行为对两条验收场景逐条通过，补上 change 侧场景声明与蓝图侧 `links.changes` 双侧登记。

- 内核 `lib/recruiter-path-guide.js`（纯函数、零 IO）：
  - `guideRecruiter({ intent, whatToHire, habit, ask })` 按招聘意图闭集（`collect-resumes` / `verifiable-hiring`，含别名归一；未知/缺失 fail-closed 报 `RECRUITER_PATH_INTENT_REQUIRED` / `RECRUITER_PATH_UNKNOWN_INTENT`）给出路径建议；只原样回显招聘方说过的「招什么 / 习惯什么」，没说留空不编造。
  - 传统路径：`recommended=traditional`，步骤按序「发 JD / 筛人 / 约面」，`keepsCurrentHabit=true`，边界对象 `NOT_AN_ATS` 明示「本产品不做 ATS」并点名三项排除项（岗位列表轰炸 / 简历自动筛人 / 面试流程管理），并顺带给出可选升级选项 `UPGRADE_OPTION`（`pathId=commitment`、「若想按判据裁决录用，可立承诺」、三项代价预览）。
  - 承诺路径：`recommended=commitment`，步骤「立可裁承诺 / 收竞价与试作 / 按判据裁决」，`costs` 逐条必填明示三项代价「要写判据与 counterCase / 要给期限与在险额 / 录用结论可被第三方复跑」，`guarantees.thirdPartyRerun=true`，并说明不必放弃传统平台（两路可并用）。
- `scripts/recruiter-path.mjs`：CLI `guide --intent <...> [--what ...] [--habit ...] [--ask ...] [--out <file>] [--json]`；人读文本与 JSON 同源，`--out` 原子写入 JSON 报告；退出码 0 成功 / 2 用法或未知意图。
- `lib/recruiter-path-guide.test.mjs`：9 条单测（模块行为、意图闭集 fail-closed、CLI 两条验收路径、人读文本同源、错误面、`--out` 原子写入）。
- `scripts/test-career-stories.mjs`：`us-h-recruiter-choose-path.acc-h-rpath-1` / `acc-h-rpath-2` 两条真跑 CLI 的场景判据（临时目录、不联网、不写用户账本）。

缺的是 change 侧的场景声明与蓝图侧 `links.changes` 双侧登记。

## What Changes

1. `acceptance.yaml`：2 条 `command-succeeds` 场景声明（`us-h-recruiter-choose-path.acc-h-rpath-1` / `acc-h-rpath-2`），target 指向 `node scripts/test-career-stories.mjs --story us-h-recruiter-choose-path --scenario <id>`。
2. `specs/career-recruiter-choose-path-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
3. 蓝图 `product-blueprints/career.yaml` 的 ready 故事 `us-h-recruiter-choose-path` 双侧登记（`links.changes` 挂本 change，版本 17→18，追加 history v18；status 保持 ready，不手改 verified）。
4. 既有实现与测试不改动（`lib/recruiter-path-guide.js`、`scripts/recruiter-path.mjs`、`lib/recruiter-path-guide.test.mjs`、`scripts/test-career-stories.mjs` 均已在基线中且核验通过）。

## 判据口径

- `acc-h-rpath-1`：真跑 `node scripts/recruiter-path.mjs guide --intent collect-resumes --what 平台工程师 --habit 传统平台发 JD 收简历 --json`：`recommended=traditional`、`primaryPath.id=traditional`；步骤按序为 `发 JD→筛人→约面` 且 `keepsCurrentHabit=true`；`primaryPath.boundary.isAts=false`，`statement` 含「不做 ATS」并点名「岗位列表轰炸 / 简历自动筛人 / 面试流程管理」；`upgradeOption` 为可选（`optional=true`、`pathId=commitment`），标题为「若想按判据裁决录用，可立承诺」且代价预览为三项（判据与 counterCase / 期限与在险额 / 第三方复跑）；回显 `whatToHire="平台工程师"` 与 `habit`，`coexist.canUseBoth=true`。
- `acc-h-rpath-2`：真跑 `node scripts/recruiter-path.mjs guide --intent verifiable-hiring --what 后端工程师 --json`：`recommended=commitment`；`costs` 为 3 条且均 `required=true`，文本逐条含「判据」「counterCase」「期限」「在险额」「第三方…复跑」；`guarantees.thirdPartyRerun=true`；`upgradeOption=null`；`primaryPath.canStillUsePlatform=true`，并提示可继续发 JD 收简历。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 蓝图故事写「副驾给出…建议」：本实现是确定性规则（意图闭集 + 关键词别名归一），不调用模型，也不自动探测招聘方是否持有平台账号；「习惯什么」只作为招聘方自述的 `habit` 原样回显，不联网验证。
- 蓝图场景写「本产品不做 ATS」：本实现只输出边界说明与步骤清单，不接入招聘平台、不代发 JD、不代筛简历、不代约面试。
- 蓝图场景写「若想按判据裁决录用，可立承诺」：本实现只给出升级选项与代价预览；真正立承诺（`us-h-recruiter-write-commitment`）由另一条故事承载，本 change 不创建承诺、不写承诺登记账。
- 蓝图场景写「录用结论可被第三方复跑」：本实现在承诺路径的 `costs` / `guarantees` 中明示该性质与代价；裁决复跑执行由承诺登记账与仲裁故事承载，本 change 不执行裁决。
- 本实现不持久化招聘方的选择结果（无本地账本）；每次 `guide` 根据输入重新计算，幂等可复跑。

## 非目标

- 不把蓝图故事状态改成 verified（由 Tide gate / story verdict 按证据判定）。
- 不重复实现 `lib/recruiter-path.js` 旧路线，不重构既有可用的 `recruiter-path-guide` 内核与 CLI。
- 不实现 `us-h-recruiter-write-commitment` 的立契流程与 `us-h-recruiter-decide-bid` 的拍板卡片。
- 不接入真实招聘平台/账号，不做 ATS（岗位列表轰炸/简历自动筛人/面试流程管理）。