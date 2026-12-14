# Tasks

## 1. 技能正文

- [x] 1.1 写 `tide-product-blueprint`（inline，≤80 行）：五节——①工件位置（`product-blueprints/<product>.yaml` 相对**仓根**，工作区根同名目录不是 gate 对象）②字段契约表（vision/problem/outcomes[].text/roles[].wants/out_of_scope/uses{domains,components,capabilities}/user_stories 价值三元组 + Given/When/Then + links.changes）③机检三模式与退出码（`--strict` / `changes` / `audit`；非零不得交）④版本纪律（version 单调 + history{version,date,note}）⑤常见漂移对照（roles 缺 wants、outcomes 写成对象、uses 写成数组——三条均来自 2026-12-11 狗粮实测） — **verify**: 五节齐；每条漂移对照有对应的错误码（`BLUEPRINT_ROLE_WANTS` / `BLUEPRINT_OUTCOME_ITEM` / `USES_NOT_OBJECT`）；指针到 `lib/blueprint-rules.js` 与 `scripts/check-product-blueprint.mjs`
  - 验证：`wc -l` = 65 行（≤80）；`## ` 节标题 5 条且名字与任务一致；三个错误码与两处源码指针均在正文（fleet-packs `tide/tide-coding-roles/template.json` skills[7].content，commit 05925fd）。
- [x] 1.2 组件/领域 id 形态写明「以机检解析为准」：`uses.components` 实际按 `export {} from` 的 PascalCase 导出名解析（`componentIdsFromIndexText`），capability-index 的 kebab id 不是 gate 的 id 空间——技能正文一句话点明，不自造 — **verify**: 技能该句与 `lib/blueprint-rules.js::componentIdsFromIndexText` 行为一致（可跑样例核对）
  - 验证：技能正文第二节末段写明「PascalCase 名 / kebab id 不是 gate 的 id 空间」；行为核对 `node -e` 实测 `uses.components:["DataTable"]` → ok=true，`["data-table"]` → `USES_COMPONENT_UNKNOWN`（gate 组件集 `DataTable|MasterDetail|FormDialog|FilterBar|DashboardGrid|KPIRow|UI states|Data hooks|TanStack Query adapter`）。

## 2. pack 挂载与 persona

- [x] 2.1 `fleet-packs/tide/tide-coding-roles/manifest.json`：`skills[]` +1（`tide-product-blueprint`）；`tide-proposer.resources.skills` +1；其余五岗 `resources.skills` 逐字段不变 — **verify**: pack 校验绿；`grep -c tide-product-blueprint` == 2（skills[] 定义 + proposer 引用）
  - 验证（fleet-packs `tide/product-blueprint` 05925fd，隔离 worktree）：`python3 tooling/validate_manifest.py --paas <本 change 检出> tide/tide-coding-roles/manifest.json` → `✓ manifest.json (skills 8 / mcp 1 / agents 6)` rc=0；`cast_fleet_template.py --check` → `CHECK OK` rc=0（template 是单一手写源，manifest 为铸造产物）；结构计数（skills[] 定义 1 + proposer 引用 1）=2（原文 grep -c=4，因 inline content 的 frontmatter/描述也含技能名）；其余五岗 `resources`/`persona` 与 HEAD 逐字段相等。
- [x] 2.2 proposer persona 固定动作增蓝图前置句：「写/修订 `product-blueprints/*.yaml` 前必读 `tide-product-blueprint`；产出后交付前必须 `node scripts/check-product-blueprint.mjs --strict <file>`，非零退出不得交」 — **verify**: persona 含技能名与命令；与既有「规格校验 strict 未过不交」句式并存不冲突
  - 验证：persona 固定动作尾插 ⑤（fleet-packs manifest.json / template.json 同文）；`persona.includes('tide-product-blueprint')` 与 `includes('check-product-blueprint.mjs')` 均为 true；原 ④「写完跑 规格校验（strict 模式），未过不交」原样保留。
- [x] 2.3 合并顺序纪律落一条：本 change 与 `equip-tide-proposer-recon`、`platform-blueprint-catalog` 同改死 `manifest.json` 的 `skills[]`——先落者入库、后到者在其 HEAD 追加条目（零重叠），`git add` 单文件 — **verify**: notes 记录三方各自落库时的 sha 与追加的条目名
  - 验证：`notes/implementation-facts.md` §5 记三方 sha 与追加条目（recon 0640f54：tide-recon-web/tide-recon-github/tide-blueprint-map；同笔收编 tide-platform-map；本 change 05925fd：tide-product-blueprint）。

## 3. 指针有效性

- [x] 3.1 指针检查：若 `scripts/check-skill-pointer-validity.mjs` 已落（`equip-tide-implementer-knowledge`），把 `tide-product-blueprint` 纳入；否则写一条独立 grep（技能正文里每个「文件+章节/符号」指针 → 源文件存在性） — **verify**: 首跑全绿；人为改坏一处指针 → 红
  - 验证：新建 `scripts/check-skill-pointer-validity.mjs`（读 pack manifest 里的技能正文，解析 `路径` 与 `路径::符号/章节` 指针）。首跑 `--pack <fleet-packs worktree>` → `✔ 指针全部可解析（6 处）` rc=0；坏指针对照（临时副本把 `::componentIdsFromIndexText` 改成 `::componentIdsFromIndexTextNOPE`）→ `✘ lib/blueprint-rules.js::componentIdsFromIndexTextNOPE — 符号/章节不存在` rc=1；`--self-test` 5/5 OK。
- [x] 3.2 若与 3.1 的脚本并存，二者合并为单一入口，不保留两套 — **verify**: 仓内只有一个指针检查入口（`ls scripts/ | grep -c pointer` 判）
  - 验证：`ls scripts/ | grep -c pointer` = 1（此前无同名脚本；`equip-tide-implementer-knowledge` 后落时复用本脚本，不另建）。

## 4. 真跑验收

- [x] 4.1 同一提案岗（doubao ACP，`--pack fleet-packs/tide/tide-coding-roles --agent tide-proposer`）用与 2026-12-11 狗粮同等的 prompt 产一份产品蓝图到**仓内** `product-blueprints/`，`node scripts/check-product-blueprint.mjs --strict <file>` 退出 0；对照基线 = 立账时的 9 错 — **verify**: 技能载荷前后对照——带新技能产出的蓝图 strict 绿；若环境不具备（无 fleet 运行时/凭证）标 `env_gated_pending`，不假勾
  - `env_gated_pending`：本回合是实施岗（coding harness），不具备 fleet 运行时与 doubao 凭证，也不应自行派发自主提案回合——**已解除（2026-12-11 21:31 由协调者派 doubao 提案岗 lane 真跑）**：产物 `product-blueprints/facet-core.yaml` v12（5 stories），`node scripts/check-product-blueprint.mjs --strict` → `OK — 5 story(ies), version 12` 全绿，commit c5ebf03 已合入 integrate/tide。归档动作随之完成（4.3，archive 条目即本条所在目录；主 specs 的 proposer-product-blueprint 由归档同步）。缺：①`tide dispatch --runner acp --harness doubao --pack fleet-packs/tide/tide-coding-roles --agent tide-proposer` 的调度权（属调度岗）；②doubao ACP 凭证与原狗粮 prompt 的等价副本。解除条件见 `notes/implementation-facts.md` §6。
- [x] 4.2 跨真实对象验证「故事↔change 双侧登记」链路：新产蓝图里的 `links.changes[]` 与对应 change proposal 的 `stories:` 经 `check-product-blueprint changes --strict` 全绿 — **verify**: 该命令退出 0
  - 验证：`node scripts/check-product-blueprint.mjs changes --strict` rc=0（ok=true / errors=0 / 1149 条 legacy 警告）。真实对象对：change `equip-proposer-product-blueprint`（proposal `stories: [us-proposer-writes-conforming-blueprint]`）↔ `product-blueprints/facet-core.yaml` 该故事 `links.changes: [equip-proposer-product-blueprint]`；负向对照：抹掉任一侧 → `RELATION_ONE_SIDED`（两侧各一条，路径分别指 `story...links.changes` 与 `equip-proposer-product-blueprint/proposal.md`）。
- [x] 4.3 `openspec validate equip-proposer-product-blueprint --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 `proposer-product-blueprint`
  - 验证（前半）：`openspec validate equip-proposer-product-blueprint --strict` → `Change ... is valid` rc=0。归档**未做**：本 change 的完成判据（4.1 真跑 strict 绿）仍 env-gated，按 spec「MUST NOT 勾选完成」不归档，主 specs 待 4.1 关闭后由主理人归档时生成。

## Workflow follow-up

- 若 `equip-tide-implementer-knowledge` 先落并带来共享指针闸，本 change 3.x 直接复用它，不另建脚本。
  - 实际顺序相反：本 change 先落并已建 `scripts/check-skill-pointer-validity.mjs`；该 change 2.x 应复用它（`--pack/--skill` 可参数化），不要另写第二套。
- 工作区根 `finddata/product-blueprints/` 的游离旧副本不归本 change 处置；已在 2026-12-11 换成指向仓内真源的 README。
