---
stories:
  - us-h-recruiter-write-commitment
---

# career 故事证据：招聘方立可裁承诺（人定边界与判据）

## Stories

- us-h-recruiter-write-commitment

## Why

career 蓝图里 `us-h-recruiter-write-commitment` 已是 ready，检查器口径下它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 `acceptance.yaml` 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

本仓此前的 `lib/commitment-ledger.js`（`career` 登记账内核，us-a-commitment-ledger）只提供承诺/判据/裁决的幂等登记与陈旧扫描：判据的 `counterCase` 是可选的，且 `registerCriterion` 支持判据原地升版；`lib/org-channels.js`（us-h-org-choose-channels）只在组织供给立契时强制过 counterCase。缺少「招聘方本人逐条审定承诺、发出后判据冻结、想换判据只能重新立一份承诺」的入口。本 change 把它落成可跑内核 + CLI + 场景探针：

- `lib/recruiter-commitment.js`（纯函数，零 IO）：
  - `editDraftItem`：deliver/refuse 正反两面逐条可编辑（`set` / `add` / `remove`，按条索引，每次只改指定一条，不改入参）。
  - `reviewDraft`：审定草案——deliver/refuse 正反两面非空；每条判据必须带非空 `counterCase`（写不出的进 `rejectedCriteria` 逐条点名 `COUNTERCASE_REQUIRED`，全部缺项只在 counterCase 时为 `COUNTERCASE_REQUIRED`，否则 `COMMITMENT_DRAFT_INCOMPLETE`）；`deadline` 与 `atRisk` 必填（缺失进 `missing`，deadline 归一 ISO，atRisk >= 0）。通过输出归一化 `draft`（`recruiter-commitment-draft/v1`）与 `checks` 六项。
  - `issueCommitment`：审定通过后复用 `registerCommitment` 登记进 commitment-ledger（`cm-*` 内容寻址、判据版本化、同内容幂等不重写账本）；审定不通过返回 `refused`/`issued:false`，不写账本。
  - `amendCommitment`：承诺发出后尝试改判据 → `status=rejected` / `code=CRITERIA_FROZEN_AFTER_ISSUE`，`message` 含「想换判据 = 重新立一份承诺」，`requiresNewCommitment=true`、`ledgerChanged=false`，`original` 快照给出老承诺的原判据（含版本与 counterCase）与原裁决；改其他核心条款同样拒绝（`COMMITMENT_FROZEN_AFTER_ISSUE`）。账本不做任何修改。
  - `restateCommitment`：换判据的唯一路径——新草案重新审定通过后以新 `cm-*` 入账，老承诺带原判据与原裁决原样留存；草案与原承诺完全相同 → 拒绝（`RESTATE_NOT_CHANGED`）。
- `scripts/recruiter-commitment.mjs`（CLI）：`edit` / `review` / `issue` / `amend` / `restate`；读写 JSON、`--out` 原子写、`--json`；退出码 0 = 通过/成功，1 = 拒绝（审定不通过/改判据被拒），2 = 用法或 IO 错误；默认账本沿用 `COMMITMENT_LEDGER_FILE` 或 `~/.career/commitment-ledger.json`。
- `lib/recruiter-commitment.test.mjs`：8 条单测（含 CLI 端到端）。
- `scripts/test-career-stories.mjs`：新增 `us-h-recruiter-write-commitment.acc-h-commit-1` / `acc-h-commit-2` 两条真跑 CLI 的场景判据。

缺的是 change 侧的场景声明与蓝图侧 `links.changes` 双侧登记。本包基于当前 main 基线重新落盘，不依赖上一次未落地 main 的集成产物，也不改动 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` 等上次发生合并冲突的宿主路由文件。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-h-recruiter-write-commitment.acc-h-commit-1` / `acc-h-commit-2`），target 指向 `node scripts/test-career-stories.mjs --story us-h-recruiter-write-commitment --scenario <id>`。
2. `specs/career-recruiter-write-commitment-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
3. `lib/recruiter-commitment.js`、`scripts/recruiter-commitment.mjs`、`lib/recruiter-commitment.test.mjs`：招聘方立可裁承诺（逐条编辑/审定/立契/发出后改判据拒绝/重新立契）内核、CLI 与单测。
4. `scripts/test-career-stories.mjs`：两条场景判据（真跑 CLI，临时目录、不联网、不写用户账本）。
5. 蓝图 `product-blueprints/career.yaml` 的 ready 故事 `us-h-recruiter-write-commitment` 双侧登记（`links.changes` 挂本 change，版本 18→19；status 保持 ready，不手改 verified）。

## 判据口径

- `acc-h-commit-1`：真跑 `recruiter-commitment edit` 对 deliver/refuse 正反两面逐条 set/add/remove（每次只改指定一条，另一面与同面其他条不动，落盘草案一致）→ `review` 通过：`status=approved`、`ok=true`、checks 六项（deliver/refuse/criteria/counterCases/deadline/atRisk）全 true、输出反映编辑后的正反面与每条判据 counterCase、deadline 归一 `2027-02-15T00:00:00.000Z`、atRisk=300；判据写不出 counterCase → `review` exit 1：`status=refused` / `code=COUNTERCASE_REQUIRED`、`missing=["criteria[1].counterCase"]`、`rejectedCriteria` 点名 index=1 / criterion=rerun-passed / code=COUNTERCASE_REQUIRED；缺 deadline 与 atRisk → `refused` 且 `missing` 同时点名两者、checks 两项 false；审定不通过 `issue` exit 1（`issued=false`）且不创建账本文件；通过后 `issue` exit 0：`commitmentId` 为 `cm-*`、承诺带编辑后 deliver/refuse、每条判据 counterCase、期限归一与在险额 300、判据版本 `{deliverable-landed:1, rerun-passed:1}`，`--out` 与 `--json` 一致；重复 `issue` 幂等返回原 id（`added=false`）且不重写账本。
- `acc-h-commit-2`：立契后用 `commitment-ledger register-verdict` 真跑登记一条 `pass` 裁决（`v-*`）→ 真跑 `recruiter-commitment amend` 改判据：exit 1、`ok=false` / `status=rejected` / `code=CRITERIA_FROZEN_AFTER_ISSUE`、`message` 含「想换判据 = 重新立一份承诺」、`requiresNewCommitment=true`、`rejected=true`、`original` 快照带老承诺原判据（2 条、counterCase 未被改写、版本 `{deliverable-landed:1, rerun-passed:1}`）与原裁决（`verdicts` 一条且 id 等于已登记裁决）；amend 前后账本文件字节零变化；`commitment-ledger read --commitment <老 id>` 读面确认老承诺原判据（counterCase=只有口头承诺没有落盘交付物）与原裁决（state=pass、criterionVersions 原快照）留存；`recruiter-commitment restate` 带新判据草案（改 counterCase + 追加 reference-checked）exit 0：`status=restated`、`supersedes=老 id`、新 `newCommitmentId != 老 id`，账本 commitments=2（老承诺判据版本与 counterCase 原样、老裁决仍挂老承诺 id、新承诺判据版本 `{deliverable-landed:1, reference-checked:1, rerun-passed:1}`）。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 蓝图场景写「deliver/refuse 正反两面逐条可编辑」：本实现以本地 JSON 草案 + CLI `edit`（按条 `set/add/remove`）承载逐条审定，不做交互式编辑器/前端表单；每一次编辑只改指定那一条，人工可逐条复核后再 `review` / `issue`。
- 蓝图场景写「每条判据带 counterCase（写不出的被拒）」：本实现在招聘方立契入口层（`reviewDraft` / `issueCommitment` / `restateCommitment`）强制全部判据带非空 `counterCase`；底层 `lib/commitment-ledger.js` 的既有内核与 `us-a-commitment-ledger` 场景（判据升版触发陈旧扫描）保持原样，未改动账本 schema。人写不出 counterCase 时被拒，不代表系统能自动判断反例语义质量——只校验非空文本。
- 蓝图场景写「期限与在险额必填」：本实现要求 `deadline` 为合法时间（归一 ISO）且 `atRisk` 为 >= 0 数字；允许 0（与 commitment-ledger 既有口径一致），不接支付/托管，在险额只是承诺记录字段。
- 蓝图场景写「承诺发出后想改判据 → 拒绝并提示『想换判据 = 重新立一份承诺』」：本实现把 `amend`（对已入账承诺的 `criteria`/`deliver`/`refuse`/`deadline`/`atRisk` 修改请求）一律拒绝并不写账本；不提供原地修改 API。要换判据走 `restate` 立一份新承诺（新 `cm-*` 内容寻址，老承诺与老裁决原样留存）。账本内不存新老承诺的链式引用字段（不改 `commitment-ledger/v1` schema），`supersedes` 关系在 `restate` 返回结果中给出。
- 「老承诺带原判据与裁决留存」：以账本文件零改动 + `commitment-ledger read` 读面核对为证；不新增独立归档文件。
- 不接远端 `fd-commitment-registry` 服务、不联网、不写用户默认账本（场景判据用临时目录与显式 `--ledger`）。

## 非目标

- 不把蓝图故事状态改成 verified（由 Tide gate / story verdict 按证据判定）。
- 不修改 `lib/commitment-ledger.js` 的登记账 schema / 既有判据升版与陈旧扫描能力。
- 不实现招聘流程管理/ATS、真人账号体系、电子签名或远端争议仲裁；不实现前端表单。
- 不判断 counterCase 的语义质量或自动生成判据，只校验必填与逐条点名。