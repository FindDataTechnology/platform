# career-recruiter-choose-path-evidence Specification

## Purpose

career 蓝图里 us-h-recruiter-choose-path 已是 ready，检查器口径下它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 acceptance.yaml 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。本 change 以既有招聘方选路指南 CLI 的真实输出为证据源，声明两条场景并把 change 双侧登记到蓝图 links.changes。

## ADDED Requirements

### Requirement: career 的 ready 故事 us-h-recruiter-choose-path 以招聘方选路指南 CLI 的真实输出为证据源

career 蓝图的 `us-h-recruiter-choose-path` SHALL 以本仓 `scripts/recruiter-path.mjs`（内核 `lib/recruiter-path-guide.js`）的 `guide` 命令输出为证据对象；判据 MUST 可执行（真跑 CLI，临时目录、不联网、不写用户账本），传统路径缺「发 JD/筛人/约面」步骤、未明示「本产品不做 ATS」或漏项、未给出可选「若想按判据裁决录用，可立承诺」升级选项、承诺路径未明示三项代价（判据与 counterCase / 期限与在险额 / 第三方可复跑）、把承诺路径的升级做成强迫或未声明可继续用传统平台时 MUST 具名报红。

#### Scenario: 只想发 JD 收简历的招聘方得到传统路径、不做 ATS 边界与可立承诺升级选项

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-recruiter-choose-path --scenario acc-h-rpath-1`
- **THEN** 退出 0：真跑 `recruiter-path.mjs guide --intent collect-resumes --what 平台工程师 --habit 传统平台发 JD 收简历 --json` 输出 `recommended=traditional`，传统路径步骤按序为「发 JD → 筛人 → 约面」且保留现有习惯（`keepsCurrentHabit=true`）；边界 `isAts=false` 且 statement 明示「本产品不做 ATS」并点名「岗位列表轰炸 / 简历自动筛人 / 面试流程管理」；顺带给出可选的升级选项（`pathId=commitment`，标题「若想按判据裁决录用，可立承诺」，含三项代价预览）；原样回显招聘方说的招什么与习惯方式

#### Scenario: 要求可核录用依据的招聘方走承诺路径并明示三项代价

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-recruiter-choose-path --scenario acc-h-rpath-2`
- **THEN** 退出 0：真跑 `recruiter-path.mjs guide --intent verifiable-hiring --what 后端工程师 --json` 输出 `recommended=commitment`；`costs` 为 3 条且逐条必填（`required=true`），明示代价「要写判据与 counterCase」「要给期限与在险额」「录用结论可被第三方复跑」；`guarantees.thirdPartyRerun=true`、`upgradeOption=null`；同时声明不必放弃传统平台（`canStillUsePlatform=true`）

#### Scenario: us-h-recruiter-choose-path 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-recruiter-choose-path-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/career.yaml` 的 `us-h-recruiter-choose-path` 的 `links.changes` 含 `career-recruiter-choose-path-evidence`，且 status 仍为 ready