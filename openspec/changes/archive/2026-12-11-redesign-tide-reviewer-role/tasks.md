# Tasks

> 全部锚点已在 design.md 固化——**不要重新调研**；直接按任务做。规则照 tide worker 通则：不 build、不 commit、只改本 change 点名的文件、勾掉真正完成的任务。

## 1. fleet-packs：技能与 persona（worktree = fleet-packs 的干净检出，从 origin/main 80bd446 起）

- [x] 1.1 修既有漂移：把 `tide-openspec-workflow` 技能正文（origin/main 的 `tide/tide-coding-roles/manifest.json` `skills[0].content`）搬回 `tide/tide-coding-roles/template.json` 的 `skills[]` —— **verify**: `python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check` 的 `drifted keys` 不再含 `skills` ｜ **验证记录**：`cast_fleet_template.py tide/tide-coding-roles --check` → `CHECK OK: manifest.json 与铸造结果逐字段一致`（`skills` 不再出现在 drifted keys）。
- [x] 1.2 两件 vendor 技能内联进 template `skills[]`：`ponytail-review`（正文在 `openspec/changes/redesign-tide-reviewer-role/notes/vendor/ponytail-review.SKILL.md`，原样搬，MIT，`provenance: {kind:"vendor", origin:"https://github.com/DietrichGebert/ponytail", revision:"14f133a35df6c6e629faaec19135c0aa79d05665", license:"MIT"}`）；`ocr-code-review-delegate`（正文在 `notes/vendor/ocr-code-review-delegate.SKILL.md`，Apache-2.0，`revision:"6bb0753a002fc6277ddb93be8980cba580362eab"`，正文头部加降级纪律段：`ocr` 不在时按 preview 纪律逐文件自审 + 报数写明 `ocr-unavailable`）—— **verify**: `python3 ~/.agents/skills/facet-pack-builder/scripts/validate_manifest.py tide/tide-coding-roles/manifest.json` 无 provenance 错误；`python3 scripts/skill_redline_scan.py`（或 cast 内置扫描）零命中 ｜ **验证记录**：`validate_manifest.py` 走真源校验器 → `✓ manifest.json (skills 3 / mcp 1 / agents 6)`（两件 vendor 的 provenance origin/revision/license 零错误）；`scripts/skill_redline_scan.py --dir tide` → `扫描 4 份文档，命中 0 条`。
- [x] 1.3 `agents[tide-reviewer]` 改三维 persona（spec 一致性 / 代码质量 / 四条硬约束；留痕段改「结论写 fd-memory `tide/<wave>/review/<change>` 页，打回理由不得为空」，删 `recordReview` 字样）；`resources.skills` 增两件；`resources.mcpTools["fd-memory"]` 增 `memory_write_page`；`resources.toolFace = "review"` —— **verify**: template 里 reviewer 的 resources 四维齐全；重建 manifest 后 `validateTideTopology`（见 3.2）不报 `TIDE_ROLE_*` ｜ **验证记录**：template 的 reviewer `resources` 四维齐（skills 3 件 / mcpTools 含 `memory_write_page` / toolFace=`review`）；真铸 `validateTideTopology: OK（六岗 / 三预设 / harness 已验证 / 0 handoff）`。
- [x] 1.4 其余五岗 `resources.toolFace` 按 design 的六档映射落齐（orchestrate/docs/code/verify/merge）；若判定需额外论证可只留审核岗，在 notes 写明 —— **verify**: `--check` 绿；`lib/pack-manifest.js` 的 `RESOURCE_TOOL_FACES` 枚举校验通过 ｜ **验证记录**：六岗 toolFace 落齐；`node --test server/tide-topology.test.js` 的「each permission label declares the duty matrix's toolFace」用例绿（六档集合相等）。
- [x] 1.5 `tide-coding-fleet/template.json` 审核岗成员 `promptTemplate` 同步三维 + fd-memory 留痕；`cast.json` 的 i18n en/ja/es/fr 审核岗描述同步 —— **verify**: `cast_fleet_template.py tide/tide-coding-fleet --check` CHECK OK ｜ **验证记录**：`cast_fleet_template.py tide/tide-coding-fleet --check` → `CHECK OK`；en/ja/es/fr 四语的审核岗描述均含「代码质量 / code quality」。
- [x] 1.6 重铸两包 manifest 并跑全闸：`cast_fleet_template.py <pack>`（真铸造，触发 prevalidation）→ `validate_manifest.py` → `python3 tooling/check_en_coverage.py tide/tide-coding-roles/manifest.json`（新增两件技能的 `i18n.en.skills.<name>.description` 必须补）—— **verify**: 四道全绿；`git status` 只有点名的六个文件被改 ｜ **验证记录**：两包真铸（roles → `validatePackManifest: OK (skills 3 / mcp 1 / agents 6)`；fleet → `parseFleetTemplate: OK` + `validateTideTopology: OK` + `validatePackManifest: OK`），随后两包 `--check` 双 `CHECK OK`；`check_en_coverage.py` roles 24/24、fleet 5/5（自检 3/3）；`git status` 只多出两包 `manifest.json` 派生件。

## 2. paas-tide：运行时工具面

- [x] 2.1 `server/tide-topology.js` `TIDE_ROLE_TOOLS["tide-reviewer"]` 增 `memory_write_page` —— **verify**: `node --test server/tide-topology.test.js` 全绿；负例：只改 pack 不改此处 → `TIDE_ROLE_MCP_TOOLS_WIDEN` ｜ **验证记录**：`FP_PACKS_ROOT=<fleet-packs worktree> node --test server/tide-topology.test.js` → `tests 16 / pass 16 / fail 0`；负例（baseline topology 1b0b5ba + 新 pack）→ `TIDE_ROLE_MCP_TOOLS_WIDEN：role 'tide-reviewer' tool 'memory_write_page' exceeds its duty-level tool face`。
- [x] 2.2 全仓 grep 确认 persona/promptTemplate 不再出现 `recordReview` 字样（模板与产物两处） —— **verify**: `grep -rn "recordReview" tide/` 零命中（fleet-packs 侧）；paas-tide 侧只在 `lib/wave-ledger.js` 定义与 workbench 读面保留 ｜ **验证记录**：`grep -rn recordReview tide/`（fleet-packs）→ 0 命中；paas 侧只剩 `lib/wave-ledger.js:528` 的定义与 workbench/测试读面。

## 3. 跨仓一致性与负例

- [x] 3.1 topology × pack 双处一致正例：两处齐 → `validateTideTopology` 对真实两 manifest 绿 —— **verify**: 一次实跑输出 `{ok:true, errors:[]}` ｜ **验证记录**：`readTidePackInputs` 读真实两 manifest → `{ok: true, errors: [], warnings: []}`（cast fleet 的拓扑闸同一次输出）。
- [x] 3.2 负例：`resources.mcpTools["fd-memory"]` 去掉 `memory_write_page`（或 topology 不改）→ 被点名拦下，两个方向各一条 —— **verify**: 两条失败输出各点名 `TIDE_ROLE_MCP_TOOLS_WIDEN` 或 `TIDE_ROLE_MCP_TOOLS_REQUIRED` ｜ **验证记录**：方向①（topology 不改、pack 已声明）→ `TIDE_ROLE_MCP_TOOLS_WIDEN`；方向②（topology 已授、pack 去掉）→ `TIDE_ROLE_MCP_TOOLS_REQUIRED：role 'tide-reviewer' must declare duty tool 'memory_write_page' granted by TIDE_ROLE_TOOLS`（本 change 给 duty 面补了下限判据，见 notes §9）。
- [x] 3.3 `python3 scripts/test_tide_build_gate.py`（PAAS_ROOT 指向本 worktree）7 例全绿 —— **verify**: 退出码 0 ｜ **验证记录**：`PAAS_ROOT=<left worktree> PAAS_REPO=<left worktree> python3 scripts/test_tide_build_gate.py` → `Ran 7 tests ... OK`，exit 0。

## 4. 留痕（notes）

- [x] 4.1 写 `notes/review-role.md`：记录本次取舍（方案 A 留痕、recordReview HTTP 化挂账、ocr 镜像安装挂账、dsh 车道不消费 toolFace 的边界）—— **verify**: 文件存在且每条含「为什么不是另一个」一句话 ｜ **验证记录**：`notes/review-role.md` 存在；§1-§4 每条取舍都带「为什么不是另一个」，另附 §9 收口补记（duty 面双向、`check_en_coverage.py` 两处缺陷、本地铸造两个环境变量、声明名 vs 上游 frontmatter 名）。
