# career-resume-draft-evidence Specification

## Purpose

锁定 career 蓝图 `us-a-resume-draft`（agent 按 JD 草拟简历，只用已确认素材）的故事证据口径：以本仓 `scripts/resume-draft.mjs`（内核 `lib/resume-draft.js`）的真实输出为证据源，判定「已确认素材与目标 JD → 独立文件不覆盖旧版、每段挂素材 id、素材没有的不写入」与「JD 关键词与素材对不上 → 缺项列待补充清单交人、不编造」两条验收场景，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 只用已确认素材生成可追溯简历，输出独立文件不覆盖旧版

草稿生成 MUST 只消费素材库中已确认（`confirmed:true` 或 `status:"confirmed"`）且未删除的素材，未确认/已删除素材 MUST NOT 写入正文（仅在结果 `materials.excluded` 记 id）；正文每条 heading/要点/段落 MUST 以 `[素材:<id>]`（JD 来源以 `[JD]`）标注素材 id，并附「出处索引」把素材 id 映回素材项原话出处；素材条目与要点 MUST 按 JD 关键词命中数降序重排（同分保持原序，只重排原文不改写）；输出 MUST 为独立新文件（`resume-<slug>.md`，已存在则递增为 `resume-<slug>-v2.md`、`-v3.md`…，以 `flag:"wx"` 原子占位），MUST NOT 覆盖既有版本文件。

#### Scenario: 已确认素材与目标 JD 生成每段挂素材 id 的独立简历文件

- **GIVEN** 素材库含已确认的 profile / 2 段工作经历 / 项目 / 技能 / 教育素材，并混入 1 条未确认素材（含 Kubernetes/数据治理 字样）与 1 条已删除素材；目标 JD 关键词 `["Node.js","TypeScript","PostgreSQL","高并发","分布式"]` 全部被已确认素材覆盖
- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-resume-draft --scenario acc-a-resume-1`
- **THEN** 退出 0 并输出 `pass us-a-resume-draft.acc-a-resume-1`：首跑输出 `resume-backend.md`（v1，sha256 与 JSON 一致）；未确认/已删除素材内容不在文件中且 `materials.excluded.unconfirmed/deleted` 记其 id；待补充清单为空；待补充清单之前的每条列表项/小标题均以 `[素材:<id>]` 或 `[JD]` 结尾，包含全部 6 条已确认素材 id 与「出处索引」原话；命中关键词最多的要点（主导交易系统重构）与经历条目（mat-exp-1）排前；再生成一次输出 `resume-backend-v2.md`（v2）且旧文件字节不变

### Requirement: JD 关键词与已确认素材对不上时列待补充清单交人，不编造

对每个 JD 关键词，生成 MUST 只在已确认且未删除素材的可渲染字段中匹配；匹配不到的关键词 MUST 列入 `pendingSupplement` 并在 markdown「待补充清单」小节逐条列出（原因：已确认素材无对应内容，待本人补充确认），MUST NOT 写入简历正文（待补充清单之前），MUST NOT 因未确认素材含该关键词而视为已匹配，MUST NOT 编造任何无素材出处的经历/数字/技能。

#### Scenario: JD 关键词对不上素材时缺项列待补充清单且正文不出现

- **GIVEN** 同一素材库（未确认素材含 Kubernetes/数据治理 字样），目标 JD 关键词 `["Node.js","Kubernetes","数据治理","Rust"]`（只有 Node.js 在已确认素材里有）
- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-resume-draft --scenario acc-a-resume-2`
- **THEN** 退出 0 并输出 `pass us-a-resume-draft.acc-a-resume-2`：`pendingSupplement` 恰为 `Kubernetes / 数据治理 / Rust`，`matchedKeywords` 只有 `Node.js`；未确认素材不参与匹配；markdown 含「## 待补充清单」并逐条列出三个缺项；待补充清单之前的正文不含这三个词；`trace` 中无这些无出处内容

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/career-resume-draft-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/career.yaml` 的 `us-a-resume-draft` MUST 在 `links.changes` 登记 `career-resume-draft-evidence`，且故事 `status` 保持 `ready`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-resume-draft-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml`
- **THEN** 前者输出 `career-resume-draft-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/career.yaml: OK — 23 story(ies), version 15`（exit 0）