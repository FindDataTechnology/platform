---
stories:
  - us-a-employer-attestation
---

# career 故事证据：agent 查雇主事实（三源+零命中标注）

## Stories

- us-a-employer-attestation

## Why

career 蓝图里 `us-a-employer-attestation` 已是 ready，但它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 `acceptance.yaml` 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

实现本体已在前序批次落地（提交 `7e2a53c866`，sprint-20261227-222603 pkt-067）：

- `lib/employer-attestation.js`（纯函数内核，零 IO）：主体锚校验 `parseAnchor`（只接受 18 位统一社会信用代码 + GB 32100-2015 校验位，或带法定组织形式后缀的企业法律全称；品牌名拒绝并提示改用信用代码或法律全称）、三源核验编排 `attestEmployer`（工商 / 裁判文书 / 省级工资各自产出 `status / source / queriedAt`；劳动争议按案由+年份分组 `laborDisputes`；薪资 `urban_unit` / `urban_on_post` 两口径分列；零命中写「未查到」/「检索成功、无命中」；源不可用/形状不可识别/缺省份标 `unavailable` + `fallback` 降级路径，数值留空不估算）。
- `scripts/employer-attest.mjs`（CLI）：`attest --subject <信用代码|法律全称> [--province <省>] [--year <YYYY>] [--adapters <file>] [--now <iso>] [--out <file>] [--json]`；未配置适配器的源一律标 `unavailable` 并给降级路径，不以估算填充。
- `lib/employer-attestation.test.mjs`：8 条单测（含 CLI 真实命令输出）。
- `scripts/test-career-stories.mjs`：`us-a-employer-attestation.acc-a-attest-1` / `acc-a-attest-2` 两条真跑 CLI 的场景探针。

缺的是 change 侧的场景声明与蓝图侧 `links.changes` 双侧登记。本包为收口/验收包：对照两条验收场景复核现行为（两条探针 + 单测真实执行通过），补齐 story-evidence change（`acceptance.yaml`、本 `proposal.md`、`tasks.md`、`spec.md`）并把该 change 登记到 `product-blueprints/career.yaml` 的 `us-a-employer-attestation.links.changes`；不重复大规模实现，不改故事正文与 `status: ready`（不手改 verified）。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-a-employer-attestation.acc-a-attest-1` / `acc-a-attest-2`），target 指向 `node scripts/test-career-stories.mjs --story us-a-employer-attestation --scenario <id>`。
2. `specs/career-employer-attestation-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
3. 蓝图 `product-blueprints/career.yaml` 的 ready 故事 `us-a-employer-attestation` 双侧登记（`links.changes` 挂本 change，version 15→16，history 追加 v16；故事正文、两条验收场景与 `status: ready` 不变）。
4. 实现面（`lib/employer-attestation.js`、`scripts/employer-attest.mjs`、`lib/employer-attestation.test.mjs`、`scripts/test-career-stories.mjs` 两条探针）为既有落地行为，本包复核后未改其语义。

## 判据口径

- `acc-a-attest-1`：合法主体标识 `91440300708461136T`（18 位统一社会信用代码）+ 北京市 + 2024 → `employer-attest attest --json` 输出 `ok=true / degraded=false`；三源各自 `status=ok`、带 `source` 与 `queriedAt`（固定 now）；工商返回主体记录；劳动争议按案由+年份分组为 `劳动争议|2025|2,劳动合同纠纷|2024|1`；薪资两口径分列（`urban_unit=224608/ok`、`urban_on_post=null/not_found`），且薪资源不出现合并值字段（value/average/salary）。零命中适配器：工商 `status=empty` 且 label「未查到」；裁判文书 `label=检索成功、无命中` 且 `zeroHit=true`，输出不得出现「无争议」；薪资两口径均以 null 标注未查到。
- `acc-a-attest-2`：裁判文书适配器抛 timeout、工资适配器返回 `{unavailable:true, reason:"gateway_502"}` → 报告 `degraded=true`；两源各自 `status=unavailable` + reason + `fallback` 非空降级路径；薪资两口径保持 null 未被估算填充；未受影响的工商源照常 `status=ok`。未配置任何适配器时三源全部 `unavailable`（`unavailable.length=3`）、各有 fallback、薪资两口径为 null。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 三源取数通过调用方注入的适配器（`--adapters <file>` ESM 导出 `business` / `judgments` / `wages`）接入；本仓探针以临时适配器文件驱动真实 CLI 进程，未连接真实 `fd-find-data-business-mcp` / 外网 / 真实凭据。生产接线时应由适配器调用 `ia35_company_search` / `wenshu_search` / `province_wage_read`（`source` 字段即登记这三个工具来源）。
- 主体锚只接受统一社会信用代码或企业法律全称；品牌名（如「腾讯」）拒绝。
- 裁判文书检索基于标题匹配、语料为存量快照、文书隐名可能假阴性；零命中只写「检索成功、无命中」，不写成「没有争议」；这些局限在报告 `limitations` 字段中随结果输出。
- 薪资只呈现 `urban_unit`（城镇单位就业人员平均工资）与 `urban_on_post`（在岗职工平均工资）两口径，始终分列不合并；缺省级官方口径时保持 `null`，不以全国数据或估算替代；缺 `--province` 时工资源标 `unavailable` + `province_missing` 并给补参降级路径。

## Non-goals

- 不重复实现已落地的三源核验内核 / CLI / 单测 / 探针；不改变其语义。
- 不改 `product-blueprints/career.yaml` 的故事标题/正文/验收场景与 `status: ready`（不手改 verified，由 Tide gate / story verdict 按证据判定）。
- 不联网、不接触真实外部数据源或凭据；探针只用临时适配器文件与固定 `--now`，不写用户目录。
- 不修改 `server.js`、`lib/rbac-host-routes.js`、`rbac/services/facet-host.json` 等宿主路由文件（避免与最新 main 集成冲突）。