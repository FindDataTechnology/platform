# 六判据逐条对拍：add-domain-blueprints-lex（识律线四份蓝图）

审核岗（tide-reviewer）交卷，2026-12-13，波次 backlog-1797174120277-exirn2，基线 3cf5a51d3。
输入证据：`2026-12-12-b7-product-acceptance.md`（已独立抽验，不直接背书）。
判法：只认 `git diff` 最终文件内容 + 机检命令实时输出；本 change `skip_specs: true` 无 spec delta，
契约 = proposal「六判据映射」表 + tasks.yaml 卡级 acceptance。

## 改动面（对基线 3cf5a51d3 的最终文件内容）

- `product-blueprints/serious-text.yaml`：零内容改动（准入复核，符合卡 1.1「不改内容」）
- `product-blueprints/data-ontology.yaml`：+2 行（纯注释，version 3→4 注释对齐）
- `product-blueprints/serious-social.yaml`：+19 行（纯注释登记，产品意图不变）
- `product-blueprints/bench.yaml`：+10 行（纯注释，纯注释不进解析对象，contentFingerprint 不变）
- 四份蓝图主体均已在基线内交付（死 lane 保全后重派），本轮 diff 无越界改动

## 判据 1：strict 必过 —— ✔

`node scripts/check-product-blueprint.mjs --strict`（全仓）→ 10 份蓝图全 OK，`✔ strict 通过`，rc=0
（命令原文见同目录各 verify-*.md 与本轮复跑）。
单文件四连：`serious-text OK — 6 story(ies), version 2` / `data-ontology OK — 7 story(ies), version 4` /
`serious-social OK — 6 story(ies), version 1` / `bench OK — 6 story(ies), version 1`，全部 rc=0。
负向对照（真值触发）：缺字段蓝图报 7 处违反（BLUEPRINT_FIELD_MISSING / STORY_VALUE_MISSING /
STORY_ACCEPTANCE_MISSING）rc=1；out_of_scope 为空报 BLUEPRINT_OUT_OF_SCOPE_EMPTY rc=1；
uses.domains 写假 id 报 USES_DOMAIN_UNKNOWN rc=1。机检真能判红，非空转。

## 判据 2：so_that + 三段式 acceptance —— ✔

四份蓝图 25 条故事逐条有 `so_that`（用户视角价值，如 serious-text us-st-role-suites「我不为用不到的
套件付费」；data-ontology us-ont-entity-keys「主键与展示列一次拿全」），每条 acceptance 均含
given/when/then 三段。strict 的 STORY_VALUE_MISSING / STORY_ACCEPTANCE_MISSING 判据在负向对照中
实测触发，正向四文件全绿。

## 判据 3：uses.domains 只引真实 id —— ✔

四份蓝图 uses.domains 分别是 serious-text / data-ontology / serious-social / bench，
逐条对 `web/public/domains.json` 命中：:50 / :374 / :623 / :895（`grep -n '"id": ...'` 实测）。
负向对照：假 id 触发 USES_DOMAIN_UNKNOWN rc=1。serious-social 与 bench 未写 uses.capabilities
（slug 不在 capability-domains.json），是避免 USES_CAPABILITY_UNKNOWN 的正确取舍，注释已说明。

## 判据 4：out_of_scope 非空且诚实 —— ✔

四份各 6-7 条，逐条是具体边界不是车轱辘话：
- serious-text:104-111（不出具法律意见 / 不跨 owner 代管；引用 domains.json:138、market-catalog.json:201-207）
- data-ontology:111-118（不做采集调度 / 不承诺公开 demo；含「不把 bench 写进本域」：domains.json:895）
- serious-social:159-166（「不承诺按批次号回查：今天记录没有 batch_id 字段（:822）」——主动降级自己登记的文案，诚实示范）
- bench:117-124（「不把合同生成写进本域：market-catalog.json:363 的 52 工具面是合同工具」——正面回击口径冲突）
degraded 故事均标 draft 且 acceptance 写「目标行为——」前缀 +「今天不可判过」，没有未实现能力冒充 ready：
serious-text ready 4/draft 2、data-ontology ready 3/draft 4、serious-social ready 4/draft 2、bench ready 2/draft 4。

## 判据 5：每条现状断言带仓内路径或外部出处 —— ✔（抽查 path:line 均命中）

逐份抽验（非全量复述实施者清单，独立重跑）：
- serious-text：domains.json:200-223 demo.expected source=fd-legal-search-mcp/law_reference·as_of=2026-09-09 ✔；
  market-catalog.json:201-207 fd-legal-search-mcp ✔；:281-287 fd-text-core ✔；:377-383 lex-ops-mcp（owner-only）✔；
  PRODUCT.md:47 五线命名 ✔
- data-ontology：domains.json:546-550 securities_industry_monitor 49 行 12 列·主键 (code, metric, period) ✔；
  :4554-4573 ontology 轴 used_by=[bench, data-ontology] ✔；market-annotations.json:16227 domain_list ✔
- serious-social：domains.json:822 sample.body 真实记录（无 source/batch_id、prompt_version=v7、evidence_spans）✔；
  market-annotations.json:13855-13857 list_scores 只给 as_of+evidence_spans ✔；faces :854-865 ✔
- bench：domains.json:1069-1074 demo.expected pipeline_list 样例（contract_type/rubric_name/score/n_passed/n_criteria）✔；
  :1085-1089 channel_evidence「登录页 200；pipeline_list 经 MCP 真取」文案 ✔；market-annotations.json:16524-16550
  pipeline_list brief ✔；docs/mcp-annotation-repo-source-receipt.md:81-82（/law-bench public/52 tools、匿名 401）✔
负向对照在案：data-ontology 与 bench 的「无带日期共列/调用回执」grep 复核成立，故 O3/us-ont-shared-console/
us-bench-batch-list 等降 draft 的口径可信。

## 判据 6：先审计既有蓝图再补新 —— ✔（产物面成立）

每份蓝图头注均有「先审计后新增」段：开工前复跑全仓 strict + changes --strict（基线记录在注），
且 history v1-v4 逐轮写明审计发现（legal-kg 共列无回执→降 draft；source/batch_id 口径漂移→按实现事实降
batch review）。16 领域对数（domains.json 顶层 16 个领域）与每卡白名单只含本文件、不写单侧
links.changes 的纪律一致（写单侧会 RELATION_ONE_SIDED，由 changes --strict 兜底）。

## 机检门（判据 1 的 changes 侧）

`node scripts/check-product-blueprint.mjs changes --strict` → rc=0、ERROR 计数 0
（豁免审计 68 条 story: none；WARN 均为本卡白名单外的他 change 既有声明）。

## 发现（一条，should-fix，不打回）

1. **proposal.md:10-11 与 design.md:11 引用的审计基线文档不存在**：
   `openspec/changes/tide-blueprint-change-impact/notes/2026-12-12-serious-text-blueprint-audit.md`
   全仓 `find`/`grep` 零命中；tide-blueprint-change-impact/notes/ 现只有 authoring-via-proposer /
   recon-skill-need / verified-speedup-three-gaps 三份。判据 6 的「审计基线＝该文件 §1-§2」证据链断头。
   实质不受损：审计结论已内联四份蓝图头注与 history，本轮机检独立复跑全部通过。
   解除条件：补该审计文档（16 领域/6 蓝图对账 + F1-F7）或在 proposal 改引实际存在的文档。

## 结论

六判据逐条通过；唯一发现为文档悬空引用（should-fix）。四份蓝图正文诚实、分层清晰、
锚点可复现，双机检 rc=0。verdict: pass（附一条 should-fix 记录）。