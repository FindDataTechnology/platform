# Tasks

## 1. 故事证据载体

- [x] 1.1 核验既有实现 `lib/recruiter-path-guide.js`、`scripts/recruiter-path.mjs`、`lib/recruiter-path-guide.test.mjs` 与故事两条验收场景一致，不重复大规模实现
- [x] 1.2 新增 `openspec/changes/career-recruiter-choose-path-evidence/acceptance.yaml`，以 2 条 `command-succeeds` 声明覆盖 `acc-h-rpath-1` / `acc-h-rpath-2`，target 指向 `node scripts/test-career-stories.mjs --story us-h-recruiter-choose-path --scenario <id>`
- [x] 1.3 新增 `openspec/changes/career-recruiter-choose-path-evidence/specs/career-recruiter-choose-path-evidence/spec.md`，记录能力增量与两条场景判据
- [x] 1.4 新增 `openspec/changes/career-recruiter-choose-path-evidence/proposal.md`、`.openspec.yaml`、`tasks.md`
- [x] 1.5 在 `product-blueprints/career.yaml` 为 `us-h-recruiter-choose-path` 登记 `links.changes: [career-recruiter-choose-path-evidence]`，蓝图 version 17→18、updated 2026-12-29 并追加 history v18（故事正文、两条验收场景与 `status: ready` 不变）
- [x] 1.6 运行 `openspec archive career-recruiter-choose-path-evidence --yes` 将 change 归档到 `openspec/changes/archive/2026-12-29-career-recruiter-choose-path-evidence/` 并合并主规格 `openspec/specs/career-recruiter-choose-path-evidence/spec.md`

## 2. 验证

- [x] 2.1 `node scripts/test-career-stories.mjs --story us-h-recruiter-choose-path --scenario acc-h-rpath-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-h-recruiter-choose-path --scenario acc-h-rpath-2` → pass（exit 0）
- [x] 2.3 `node --test lib/recruiter-path-guide.test.mjs` → tests 9 / pass 9 / fail 0
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs career-recruiter-choose-path-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` → OK — 23 story(ies), version 18
- [x] 2.6 `openspec validate career-recruiter-choose-path-evidence --strict` → valid
- [x] 2.7 `git diff --check` 通过

## 3. 诚实边界 / 未做（不改故事状态）

- [x] 3.1 蓝图故事写「副驾给出…建议」：本实现是确定性规则（意图闭集 + 别名归一），不调用模型、不探测平台账号；`habit` 只原样回显招聘方自述（边界登记已核对：`lib/recruiter-path-guide.js` 的 `resolveIntent` / `guideRecruiter` 与单测）
- [x] 3.2 蓝图场景写「本产品不做 ATS」：只输出边界说明与步骤清单，不接入招聘平台、不代发 JD/代筛简历/代约面试（边界登记已核对：`NOT_AN_ATS` / `TRADITIONAL_PATH` 与 `acc-h-rpath-1` 探针）
- [x] 3.3 蓝图场景写「可立承诺」升级选项：只给升级文案与代价预览，不创建承诺、不写承诺登记账（边界登记已核对：`UPGRADE_OPTION` 与 `acc-h-rpath-1` 探针）
- [x] 3.4 蓝图场景写「录用结论可被第三方复跑」：只在承诺路径 `costs` / `guarantees` 明示该性质与代价，不执行裁决（边界登记已核对：`COMMITMENT_COSTS` / `COMMITMENT_PATH.guarantees` 与单测、`acc-h-rpath-2` 探针）
- [x] 3.5 本实现不持久化选择结果，每次 `guide` 按输入重新计算，幂等可复跑（边界登记已核对：内核零 IO、`scripts/recruiter-path.mjs` 仅在显式 `--out` 时原子写报告）
- [x] 3.6 故事 `status` 保持 `ready`，不手改为 verified；是否升 verified / 归档留给 Tide gate/verdict 与流程门（已核对 `product-blueprints/career.yaml` 的 `us-h-recruiter-choose-path.status: ready`，本包未改故事状态）

## Workflow follow-up

- `career-recruiter-choose-path-evidence` 归档后主规格位于 `openspec/specs/career-recruiter-choose-path-evidence/spec.md`。
- `product-blueprints/career.yaml` 的 `us-h-recruiter-choose-path` `status` 保持 `ready`，由 Tide gate/verdict 按场景证据结算。