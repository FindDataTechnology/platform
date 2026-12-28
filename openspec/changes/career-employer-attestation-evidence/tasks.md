# Tasks

## 1. 故事证据载体（收口）

- [x] 1.1 对照蓝图文案复核既有实现 `lib/employer-attestation.js`、`scripts/employer-attest.mjs`、`lib/employer-attestation.test.mjs`（前序提交 `7e2a53c866`），未改其语义
- [x] 1.2 补强 `scripts/test-career-stories.mjs` 的 `us-a-employer-attestation.acc-a-attest-1` 零命中判据：三源各自带 `source` + `queriedAt`，工资零命中 `status=empty` / label「未查到」 / 两口径 `not_found`
- [x] 1.3 新增 `openspec/changes/career-employer-attestation-evidence/acceptance.yaml` 与 `specs/career-employer-attestation-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `acc-a-attest-1` / `acc-a-attest-2`
- [x] 1.4 在 `product-blueprints/career.yaml` 为 `us-a-employer-attestation` 登记 `links.changes: [career-employer-attestation-evidence]`，蓝图 version 15→16 并追加 history v16（故事正文、两条验收场景与 `status: ready` 不变）
- [x] 1.5 按 `doc-change-summary@1.0.0` 模板补全 `docs/tide/sprints/sprint-20261229-032154/pkt-059-change-summary/instance.json`（status=review）

## 2. 验证

- [x] 2.1 `node scripts/test-career-stories.mjs --story us-a-employer-attestation --scenario acc-a-attest-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-a-employer-attestation --scenario acc-a-attest-2` → pass（exit 0）
- [x] 2.3 `node --test lib/employer-attestation.test.mjs` → tests 8 / pass 8 / fail 0
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs career-employer-attestation-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` → OK — 23 story(ies), version 16
- [x] 2.6 `/opt/homebrew/bin/openspec validate career-employer-attestation-evidence --strict` → valid
- [x] 2.7 `biome check scripts/test-career-stories.mjs`、`node --check`、`git diff --check` 通过

## 3. 诚实边界 / 未做（不改故事状态）

（以下为边界登记与未做事项，按仓库 archive-hygiene 规范保持未勾选，不宣告 complete-but-open；change 归档由后续收尾流程执行。）

- [ ] 3.1 三源适配器由调用方注入（`--adapters <file>`）；本仓探针以临时适配器文件驱动真实 CLI 进程，未连接真实 `fd-find-data-business-mcp` / 外网 / 真实凭据（边界登记已核对：探针只用临时目录 + 固定 `--now`，无网络调用）
- [ ] 3.2 主体锚仅接受统一社会信用代码（18 位 + GB 32100-2015 校验位）或企业法律全称；品牌名拒绝（边界登记已核对：`lib/employer-attestation.test.mjs` 主体锚用例覆盖）
- [ ] 3.3 裁判文书检索局限（标题匹配、存量快照、文书隐名假阴性；零命中不写「无争议」）在报告 `limitations` / `zeroHitDiscipline` 输出（边界登记已核对：探针零命中判据 + `lib/employer-attestation.js` `LIMITATIONS`）
- [ ] 3.4 薪资两口径 `urban_unit` / `urban_on_post` 始终分列，不合并、不估算；缺省份标 `unavailable`/`province_missing` 并给降级路径（边界登记已核对：`acc-a-attest-1` 两口径判据与单测缺省份用例）
- [ ] 3.5 故事 `status` 保持 `ready`，不手改为 verified；是否升 verified / 归档留给 Tide gate/verdict 与流程门（已核对 `product-blueprints/career.yaml` 的 `us-a-employer-attestation.status: ready`，本包未改故事状态）

## Workflow follow-up

- 归档 `career-employer-attestation-evidence` 时按流程把 `specs/career-employer-attestation-evidence/spec.md` 合并进 `openspec/specs/`。
- `product-blueprints/career.yaml` 的 `us-a-employer-attestation` `status` 保持 `ready`，由 Tide gate/verdict 按场景证据结算。