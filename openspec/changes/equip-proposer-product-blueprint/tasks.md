# Tasks

## 1. 技能正文

- [ ] 1.1 写 `tide-product-blueprint`（inline，≤80 行）：五节——①工件位置（`product-blueprints/<product>.yaml` 相对**仓根**，工作区根同名目录不是 gate 对象）②字段契约表（vision/problem/outcomes[].text/roles[].wants/out_of_scope/uses{domains,components,capabilities}/user_stories 价值三元组 + Given/When/Then + links.changes）③机检三模式与退出码（`--strict` / `changes` / `audit`；非零不得交）④版本纪律（version 单调 + history{version,date,note}）⑤常见漂移对照（roles 缺 wants、outcomes 写成对象、uses 写成数组——三条均来自 2026-12-11 狗粮实测） — **verify**: 五节齐；每条漂移对照有对应的错误码（`BLUEPRINT_ROLE_WANTS` / `BLUEPRINT_OUTCOME_ITEM` / `USES_NOT_OBJECT`）；指针到 `lib/blueprint-rules.js` 与 `scripts/check-product-blueprint.mjs`
- [ ] 1.2 组件/领域 id 形态写明「以机检解析为准」：`uses.components` 实际按 `export {} from` 的 PascalCase 导出名解析（`componentIdsFromIndexText`），capability-index 的 kebab id 不是 gate 的 id 空间——技能正文一句话点明，不自造 — **verify**: 技能该句与 `lib/blueprint-rules.js::componentIdsFromIndexText` 行为一致（可跑样例核对）

## 2. pack 挂载与 persona

- [ ] 2.1 `fleet-packs/tide/tide-coding-roles/manifest.json`：`skills[]` +1（`tide-product-blueprint`）；`tide-proposer.resources.skills` +1；其余五岗 `resources.skills` 逐字段不变 — **verify**: pack 校验绿；`grep -c tide-product-blueprint` == 2（skills[] 定义 + proposer 引用）
- [ ] 2.2 proposer persona 固定动作增蓝图前置句：「写/修订 `product-blueprints/*.yaml` 前必读 `tide-product-blueprint`；产出后交付前必须 `node scripts/check-product-blueprint.mjs --strict <file>`，非零退出不得交」 — **verify**: persona 含技能名与命令；与既有「规格校验 strict 未过不交」句式并存不冲突
- [ ] 2.3 合并顺序纪律落一条：本 change 与 `equip-tide-proposer-recon`、`platform-blueprint-catalog` 同改死 `manifest.json` 的 `skills[]`——先落者入库、后到者在其 HEAD 追加条目（零重叠），`git add` 单文件 — **verify**: notes 记录三方各自落库时的 sha 与追加的条目名

## 3. 指针有效性

- [ ] 3.1 指针检查：若 `scripts/check-skill-pointer-validity.mjs` 已落（`equip-tide-implementer-knowledge`），把 `tide-product-blueprint` 纳入；否则写一条独立 grep（技能正文里每个「文件+章节/符号」指针 → 源文件存在性） — **verify**: 首跑全绿；人为改坏一处指针 → 红
- [ ] 3.2 若与 3.1 的脚本并存，二者合并为单一入口，不保留两套 — **verify**: 仓内只有一个指针检查入口（`ls scripts/ | grep -c pointer` 判）

## 4. 真跑验收

- [ ] 4.1 同一提案岗（doubao ACP，`--pack fleet-packs/tide/tide-coding-roles --agent tide-proposer`）用与 2026-12-11 狗粮同等的 prompt 产一份产品蓝图到**仓内** `product-blueprints/`，`node scripts/check-product-blueprint.mjs --strict <file>` 退出 0；对照基线 = 立账时的 9 错 — **verify**: 技能载荷前后对照——带新技能产出的蓝图 strict 绿；若环境不具备（无 fleet 运行时/凭证）标 `env_gated_pending`，不假勾
- [ ] 4.2 跨真实对象验证「故事↔change 双侧登记」链路：新产蓝图里的 `links.changes[]` 与对应 change proposal 的 `stories:` 经 `check-product-blueprint changes --strict` 全绿 — **verify**: 该命令退出 0
- [ ] 4.3 `openspec validate equip-proposer-product-blueprint --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 `proposer-product-blueprint`

## Workflow follow-up

- 若 `equip-tide-implementer-knowledge` 先落并带来共享指针闸，本 change 3.x 直接复用它，不另建脚本。
- 工作区根 `finddata/product-blueprints/` 的游离旧副本不归本 change 处置；已在 2026-12-11 换成指向仓内真源的 README。
