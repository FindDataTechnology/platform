# Tasks

## 1. 三个投影器（纯函数）

- [x] 1.1 `facet/supply-catalog.js` 增 `projectComponentEntries(index, guides)`：capability-index 的 9 条 → component 物种条目（id=`component:<id>`、brief=description、human={zh-CN,en}、whenToUse 从 docs/for-agents/&lt;id&gt;.md 的 "When to use" 段取首句、provenance={source:"facet-components",updatedAt:version}）；形状不符的条目 dropped 计数 — **verify**: 单测：9 条进 9 条出；whenToUse 提取规则（缺段→dropped 或空串标注，二选一写死并测） — 验证：`node --test scripts/test-supply-catalog-projections.mjs` 14/14 绿——`component: nine in, nine out…`、`component: whenToUse is the guide's own first 'When to use' sentence`、`component: a guide with no 'When to use' section is dropped and named`（缺段→drop+点名，规则写死）。
- [x] 1.2 增 `projectDomainEntries(payload)`：16 域 → domain 物种条目（排除 visibility==internal，当前排除 1 个 gateway-m2m；brief=dossier.problem_en||problem；human=label 五语（非中英回退中文，与载荷现状一致）；whenToUse=tagline+access 语义；provenance.updatedAt=evidence.checked_at，缺失标 unknown） — **verify**: 单测：公开 15 条进、internal 1 条出且计数注明；evidence 缺失域标 unknown 不编造 — 验证：同上文件 `domain: public 15 in, internal 1 out and counted`（实际 internal 是 yizuo-platform）、`domain: evidence.checked_at rides on provenance; a missing one is 'unknown'`、`domain: human carries the payload's own five-locale posture`。
- [x] 1.3 增 `projectCapabilityEntries(domains)`：12 能力轴 → capability 物种条目（id=`capability:<slug>`、brief=summary.en、human=labels 五语、whenToUse=boundary.en、provenance={source:"capability-domains"}、internal entry 标注） — **verify**: 单测：12 条进出、internal entry 标记正确 — 验证：同上文件 `capability: twelve axes in, twelve out, internal entry kept and marked`。
- [x] 1.4 三投影器缺源退化：输入为 null/缺文件时返回 `{entries: [], source: "unavailable"}`，不抛错 — **verify**: 单测三态 — 验证：同上文件 `all three projectors: absent source degrades to empty + unavailable, never throws`、`a present-but-malformed source is named, not silently empty`。

## 2. 导出管线接入

- [x] 2.1 `scripts/plaza-export.mjs`：`CATEGORY_ENUM` 增 component/domain/capability；CATEGORY_ENUM_VERSION 1→2；`facet/supply-catalog.js` 的 `SUPPLY_SPECIES` 增三物种、`SUPPLY_SPECIES_VERSION` 3→4 — **verify**: 两处枚举名集合相等的断言测试（新增物种一致性闸） — 验证：`scripts/test-plaza-export.mjs` 的 `species enums agree on the appended values (drift gate)`（两处枚举末三位同名同序、各自历史名保留、SUPPLY_SPECIES_VERSION=4、categoryEnumVersion=2），41/41 绿；导出产物 `.categories` = 八物种。
- [x] 2.2 G1 计数对账扩展：component vs capability-index 条目数、domain vs 公开域数、capability vs capability-domains 域数 — **verify**: fixture 测试：源与产物集合相等；少一条即导出红 — 验证：`blueprint species: three sources land with counts, pages and one census`（源 9/15/12 == 产物）、`blueprint gate: source count drift is a violation even when every row survived`（少一条即红）。
- [x] 2.3 G2/G3 对新物种生效（brief/human/whenToUse/provenance 齐备 + 六 lint） — **verify**: fixture：缺 whenToUse 的 component 条目 → 导出非零退出并指名 — 验证：`blueprint G1: a component with no 'When to use' guide reds the export and names the row`（导出非零并点名）；G3 冷读在 1108 材料回放导出里对三物种全过（见 notes）。
- [x] 2.4 counts.json / llms.txt / infrastructure.md 同步带新计数 — **verify**: 导出产物里三处计数一致 — 验证：`/tmp/plaza-bp-out` 三处一致——counts.json `components 9/domains 15/capabilities 12`、llms.txt `Components (9)/Business domains (15 public)/Capability axes (12)`、infrastructure.md 物种普查表同数。

## 3. 协议技能 tide-platform-map

- [x] 3.1 写 `tide-platform-map` 正文（≤80 行）：四源判断表（catalog.json / capability-index / 外部货架 API / 目标仓）+ 三典型场景（造界面→component、造数据产品→domain、找现成能力→pack/skill/mcp）+ 「查无如实说没有，不许编材料名」纪律 + 每源一条可复制命令 — **verify**: 敏感键扫描零命中；命令可复制（catalog.json 的 curl/jq 至少一条实跑过） — 验证：`openspec/changes/platform-blueprint-catalog/pack-payload/skills/tide-platform-map.md` 57 行；`skill_redline_scan.scan_text` hits=0；catalog.json 的 curl+jq 实跑过（见 notes 第三节，live 1072/v1、导出物 1108/v2）。
- [x] 3.2 内联进 `fleet-packs/tide/tide-coding-roles/manifest.json`；proposer 与 implementer 的 `resources.skills` 挂引用 — **verify**: pack 校验绿；两岗 skills 含引用 — 验证：`/Users/chengsishi/finddata/fleet-packs` 内 `validatePackManifest` → `✓ manifest []`（仅 builtin portability warn）；manifest agents[1]（proposer）与 agents[2]（implementer）的 resources.skills 都含 tide-platform-map；applier `--check` rc=0。
- [x] 3.3 **两技能共存，不合并不改对方文件**：`tide-blueprint-map`（equip-tide-proposer-recon 的产物，团队蓝图：产品长什么样）与 `tide-platform-map`（本 change，平台能力图：平台有什么可拼）是两个知识面。本任务只做两件事：① 两技能各加一行互相指路（「团队蓝图读法见 tide-blueprint-map / 平台能力查询见 tide-platform-map」）；② 确认两技能无冲突规则、proposer 技能列表含两者。**MUST NOT 修改 `tide-blueprint-map.md` 正文**（该文件属 equip change 的工作树在途改动，等他落定提交后本任务才能动它；若届时它未上包，则本技能独立可用，加指路行降级为可选） — **verify**: 两技能无冲突规则；proposer skills 含两者且各自 ≤80 行；`git diff` 确认未触碰 tide-blueprint-map.md — 验证：两技能各 49/57 行（≤80）；proposer skills = [tide-openspec-workflow, tide-recon-web, tide-recon-github, tide-blueprint-map, tide-platform-map]；两技能无冲突规则（一读产品该长成什么样、一读平台现有可拼，均只读）；`tide-blueprint-map.md` 在 HEAD 已提交且 `git status` 对该 change 目录为空 → 未触碰。

## 4. 真导出验收

- [x] 4.1 本机真导出（fixture 或 live base）：catalog.json 计数从 1072 增至 ≥1072+9+15+12；抽样三物种各 ≥1 条形状齐备 — **verify**: counts 与源文件逐项相等；抽样条目打印进 notes — 验证：live base 直导在**基线 f0e4d93 与本分支逐字同样红**（两条 MCP depth 404 → G3 `MCP tool surface incomplete (0/1)`、`(0/2)`，零产物，存量上游缺陷）；改用 live 1072 材料回放 + 本仓真实三源跑同一套闸，导出 `plaza-export OK: 1108 materials (… components 9 / domains 15 / capabilities 12 …), stale=true`，counts 与源文件 `equal: true`，三物种抽样形状齐备（notes 第一、二节）。
- [x] 4.2 技能真查一次：客户场景「构建一个带筛选列表的管理页」按技能查询，catalog component 物种与 capability-index 都出真实命中 — **verify**: 命令与输出摘录进 notes — 验证：按技能命令实查「带筛选列表的管理页」——`component:data-table/master-detail/filter-bar` 三条命中且 guidePath 齐、capability-index 同三条命中、`filter-bar.md` 的 When to use 首句原文（notes 第三节）。
- [ ] 4.3 `openspec validate platform-blueprint-catalog --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 platform-blueprint-catalog 与 supply-catalog 的 MODIFIED 已并 — 验证：`openspec validate platform-blueprint-catalog --strict` → `Change 'platform-blueprint-catalog' is valid`，rc=0。**归档未做**：sync/archive 属主理人手势（本岗不动 openspec/specs/）；解除条件 = 主理人备份 specs 后跑 sync + archive。

## Workflow follow-up

- 外部技能不进 catalog（Non-goals）；技能里给 API 读法即可。
- G2 对五语缺译的实际判据在 1.2 实施时确认；若要求五语齐，用载荷现状的回退策略（非中英槽位回退中文）。
- plaza-refresh 的 CI 缺 component 源 → D4 退化（source:unavailable + 导出不失败），等快照裁剪问题另立 change。
