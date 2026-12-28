# career-org-choose-channels-evidence Specification

## Purpose

career 蓝图里 us-h-org-choose-channels 已是 ready，检查器口径下它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 acceptance.yaml 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

## ADDED Requirements

### Requirement: career 的 ready 故事 us-h-org-choose-channels 以组织通道组合 CLI 的真实输出为证据源

career 蓝图的 `us-h-org-choose-channels` SHALL 以本仓 `scripts/org-channels.mjs`（内核 `lib/org-channels.js`）的招聘通道组合计划、组织供给立契与组织供给履历输出为证据对象；判据 MUST 可执行（真跑 CLI，临时目录、不联网、不写用户账本），跨城/异口径记录混算、缺岗位性质分配理由、两通道口径 id 不一致、立契缺 counterCase/期限/在险额仍落账、履约记录未计入组织供给履历或缺证据/判据版本快照时 MUST 具名报红。

#### Scenario: 内部岗位制定招聘方案输出通道组合建议且两通道同口径可比

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-org-choose-channels --scenario acc-h-org-1`
- **THEN** 退出 0：`org-channels plan --json --out` 输出 `combinations`（通用岗位→平台、可验证交付岗位→承诺）及逐岗位理由；每个岗位的两通道比较 `comparable=true`、`sameCaliber=true` 且 `caliberId=cc-*` 一致，口径字段同城同岗同 CNY/month/gross/scope=city-wide；跨城记录记 `excluded:city_mismatch` 不混入统计；薪资按月薪口径归一（14薪按 月数/12 折月，未知不估算），两通道差值及对全市 p50 偏差一致；`--out` 与 `--json` 输出一致

#### Scenario: 内部团队能力对外供给走承诺市场立契且履约计入组织供给履历

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-h-org-choose-channels --scenario acc-h-org-2`
- **THEN** 退出 0：`org-channels contract` 校验 deliver/refuse 正反两面、每条判据带 counterCase、期限与在险额后，把承诺登记进 commitment-ledger（`cm-*`，sourceId=`org-supply:<orgId>:<capability>`）并挂进组织供给履历；同内容重复立契幂等返回原 id 且不重写文件；缺 counterCase 拒绝（exit 1 `COUNTERCASE_REQUIRED`）且不落账；`org-channels fulfill` 复用承诺登记账裁决（`v-*`，三态 + 判据版本快照）并把履约记录 `sf-*`（orgId/capability/commitmentId/判据版本/证据/日期）计入组织供给履历；重复履约幂等；`history --org` 读面计数与 standing=current 正确

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-org-choose-channels-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/career.yaml` 的 `us-h-org-choose-channels` 的 `links.changes` 含 `career-org-choose-channels-evidence`，且 status 仍为 ready