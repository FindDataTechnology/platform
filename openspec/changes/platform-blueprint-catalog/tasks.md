# Tasks

## 1. 三个投影器（纯函数）

- [ ] 1.1 `facet/supply-catalog.js` 增 `projectComponentEntries(index, guides)`：capability-index 的 9 条 → component 物种条目（id=`component:<id>`、brief=description、human={zh-CN,en}、whenToUse 从 docs/for-agents/&lt;id&gt;.md 的 "When to use" 段取首句、provenance={source:"facet-components",updatedAt:version}）；形状不符的条目 dropped 计数 — **verify**: 单测：9 条进 9 条出；whenToUse 提取规则（缺段→dropped 或空串标注，二选一写死并测）
- [ ] 1.2 增 `projectDomainEntries(payload)`：16 域 → domain 物种条目（排除 visibility==internal，当前排除 1 个 gateway-m2m；brief=dossier.problem_en||problem；human=label 五语（非中英回退中文，与载荷现状一致）；whenToUse=tagline+access 语义；provenance.updatedAt=evidence.checked_at，缺失标 unknown） — **verify**: 单测：公开 15 条进、internal 1 条出且计数注明；evidence 缺失域标 unknown 不编造
- [ ] 1.3 增 `projectCapabilityEntries(domains)`：12 能力轴 → capability 物种条目（id=`capability:<slug>`、brief=summary.en、human=labels 五语、whenToUse=boundary.en、provenance={source:"capability-domains"}、internal entry 标注） — **verify**: 单测：12 条进出、internal entry 标记正确
- [ ] 1.4 三投影器缺源退化：输入为 null/缺文件时返回 `{entries: [], source: "unavailable"}`，不抛错 — **verify**: 单测三态

## 2. 导出管线接入

- [ ] 2.1 `scripts/plaza-export.mjs`：`CATEGORY_ENUM` 增 component/domain/capability；CATEGORY_ENUM_VERSION 1→2；`facet/supply-catalog.js` 的 `SUPPLY_SPECIES` 增三物种、`SUPPLY_SPECIES_VERSION` 3→4 — **verify**: 两处枚举名集合相等的断言测试（新增物种一致性闸）
- [ ] 2.2 G1 计数对账扩展：component vs capability-index 条目数、domain vs 公开域数、capability vs capability-domains 域数 — **verify**: fixture 测试：源与产物集合相等；少一条即导出红
- [ ] 2.3 G2/G3 对新物种生效（brief/human/whenToUse/provenance 齐备 + 六 lint） — **verify**: fixture：缺 whenToUse 的 component 条目 → 导出非零退出并指名
- [ ] 2.4 counts.json / llms.txt / infrastructure.md 同步带新计数 — **verify**: 导出产物里三处计数一致

## 3. 协议技能 tide-platform-map

- [ ] 3.1 写 `tide-platform-map` 正文（≤80 行）：四源判断表（catalog.json / capability-index / 外部货架 API / 目标仓）+ 三典型场景（造界面→component、造数据产品→domain、找现成能力→pack/skill/mcp）+ 「查无如实说没有，不许编材料名」纪律 + 每源一条可复制命令 — **verify**: 敏感键扫描零命中；命令可复制（catalog.json 的 curl/jq 至少一条实跑过）
- [ ] 3.2 内联进 `fleet-packs/tide/tide-coding-roles/manifest.json`；proposer 与 implementer 的 `resources.skills` 挂引用 — **verify**: pack 校验绿；两岗 skills 含引用
- [ ] 3.3 **两技能共存，不合并不改对方文件**：`tide-blueprint-map`（equip-tide-proposer-recon 的产物，团队蓝图：产品长什么样）与 `tide-platform-map`（本 change，平台能力图：平台有什么可拼）是两个知识面。本任务只做两件事：① 两技能各加一行互相指路（「团队蓝图读法见 tide-blueprint-map / 平台能力查询见 tide-platform-map」）；② 确认两技能无冲突规则、proposer 技能列表含两者。**MUST NOT 修改 `tide-blueprint-map.md` 正文**（该文件属 equip change 的工作树在途改动，等他落定提交后本任务才能动它；若届时它未上包，则本技能独立可用，加指路行降级为可选） — **verify**: 两技能无冲突规则；proposer skills 含两者且各自 ≤80 行；`git diff` 确认未触碰 tide-blueprint-map.md

## 4. 真导出验收

- [ ] 4.1 本机真导出（fixture 或 live base）：catalog.json 计数从 1072 增至 ≥1072+9+15+12；抽样三物种各 ≥1 条形状齐备 — **verify**: counts 与源文件逐项相等；抽样条目打印进 notes
- [ ] 4.2 技能真查一次：客户场景「构建一个带筛选列表的管理页」按技能查询，catalog component 物种与 capability-index 都出真实命中 — **verify**: 命令与输出摘录进 notes
- [ ] 4.3 `openspec validate platform-blueprint-catalog --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 platform-blueprint-catalog 与 supply-catalog 的 MODIFIED 已并

## Workflow follow-up

- 外部技能不进 catalog（Non-goals）；技能里给 API 读法即可。
- G2 对五语缺译的实际判据在 1.2 实施时确认；若要求五语齐，用载荷现状的回退策略（非中英槽位回退中文）。
- plaza-refresh 的 CI 缺 component 源 → D4 退化（source:unavailable + 导出不失败），等快照裁剪问题另立 change。
