# career-employer-attestation-evidence Specification

## Purpose

锁定 career 蓝图 `us-a-employer-attestation`（agent 查雇主事实：三源+零命中标注）的故事证据口径：以本仓 `scripts/employer-attest.mjs`（内核 `lib/employer-attestation.js`）的工商 / 裁判文书 / 省级工资三源核验真实 CLI 输出为证据源，判定「合法主体标识时三源各自返回结果或明确未查到、劳动争议按案由+年份列出、薪资两口径分列」与「某源不可用时该源标 unavailable 并给降级路径、不以估算填充」两条验收场景，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 合法主体标识的三源核验各自返回结果或明确未查到，劳动争议按案由+年份列出，薪资两口径分列

核验 MUST 以统一社会信用代码（18 位 + GB 32100-2015 校验位）或企业法律全称为主体锚（品牌名拒绝）；工商 / 裁判文书 / 省级工资三源 SHALL 各自输出 `status`（ok|empty|unavailable）、`source` 与 `queriedAt`；零命中 MUST 明确写「未查到」（工商）/「检索成功、无命中」（裁判文书），MUST NOT 写成「无争议」或「没有争议」，也 MUST NOT 以估算值填充；劳动争议 MUST 按案由+年份分组列出；薪资 MUST 以 `urban_unit`（城镇单位就业人员平均工资）/ `urban_on_post`（在岗职工平均工资）两口径分列，MUST NOT 合并为单一值。

#### Scenario: 合法主体标识核验输出三源结果、案由+年份分组与两口径薪资

- **GIVEN** 合法主体标识（统一社会信用代码 `91440300708461136T`）、省份 `北京市`、年份 `2024`，三源适配器分别返回工商记录、3 条劳动争议裁判文书（劳动争议 2025 两条 / 劳动合同纠纷 2024 一条）、省级工资两口径记录（urban_unit=224608 / urban_on_post 缺失）
- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-employer-attestation --scenario acc-a-attest-1`
- **THEN** 退出 0 并输出 `pass us-a-employer-attestation.acc-a-attest-1`：`attest --json` 报告 `ok=true / degraded=false`；三源各自 `status=ok` 且带 `source` 与固定 `queriedAt`；工商返回主体名称；劳动争议分组为 `劳动争议|2025|2,劳动合同纠纷|2024|1`；薪资 `urban_unit=224608/ok`、`urban_on_post=null/not_found` 且无合并值字段；零命中适配器下工商 label「未查到」、裁判文书 label「检索成功、无命中」且 `zeroHit=true`、输出不含「无争议」、薪资两口径均为 null

### Requirement: 某源不可用时该源标 unavailable 并给降级路径，不以估算填充

某源不可用（适配器抛错、返回 `unavailable`/`ok:false`、未配置适配器、返回形状不可识别或缺少省份）时，该源 MUST 标 `status=unavailable` 并带 `reason` 与非空 `fallback` 降级路径；受影响薪资口径 MUST 保持 `null`，MUST NOT 以估算值或其他口径填充；未受影响的其他源 SHALL 照常返回结果；报告整体 MUST 标 `degraded=true` 且 `unavailable` 列出降级源。

#### Scenario: 某源不可用标 unavailable 并给降级路径，未用估算填充

- **GIVEN** 工商适配器正常返回，裁判文书适配器抛 timeout，工资适配器返回 `{unavailable:true, reason:"gateway_502"}`（或未配置任何适配器）
- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-employer-attestation --scenario acc-a-attest-2`
- **THEN** 退出 0 并输出 `pass us-a-employer-attestation.acc-a-attest-2`：报告 `degraded=true`；裁判文书与工资两源 `status=unavailable` 且各带 `reason` 与非空 `fallback` 降级路径；薪资两口径 `value=null` 未被估算填充；工商源 `status=ok`；未配置适配器时三源全部 `unavailable`（`unavailable.length=3`）且各有 fallback、薪资两口径为 null

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/career-employer-attestation-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/career.yaml` 的 `us-a-employer-attestation` MUST 在 `links.changes` 登记 `career-employer-attestation-evidence`，且故事 `status` 保持 `ready`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-employer-attestation-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml`
- **THEN** 前者输出 `career-employer-attestation-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/career.yaml: OK — 23 story(ies), version 16`（strict 通过，exit 0）