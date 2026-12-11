# Design

## Context

见 proposal.md — Why。2026-12-11 调研的全部锚点（worker 不得重新调研，按这些直接干）：

### fleet-packs（编制真源）

- 单一真源：`tide/tide-coding-roles/template.json`（手写）→ `tooling/cast_fleet_template.py` → `manifest.json`（**派生件，禁止手改**）。`cast.json` 只放壳字段（name/description/tags/visibility/category/i18n/notes/mcpServers）。
- `cast --check` 在 origin/main 上当前是红的：`drifted keys = ['skills', 'agents']`——**origin/main 的 template.json `skills[]` 是空的，而 manifest.json 带 `tide-openspec-workflow`**（前一个 change 只回填了产物）。本 change 必须先把这项漂移修掉：把 `tide-openspec-workflow` 正文（现 manifest `skills[0].content`，3916 字节）搬回 template.json 的 `skills[]`，再叠加两件新技能。
- 现有六岗 resources 形态（origin/main manifest 实测）：每岗 `resources.skills = ["tide-openspec-workflow"]`、`mcpServers=["fd-memory"]`、`mcpTools` 见下；`tide-implementer` 有 `serving: {protocol: "a2a", harness: "claude-code"}`。**`resources.toolFace` 六档（orchestrate/docs/code/review/verify/merge）在 gitee/main 的 `lib/pack-manifest.js` 已支持**（`RESOURCE_TOOL_FACES`，枚举校验 + `acp-config-dir.js::TOOL_FACE_RULES` 物化进 `.claude/settings.json`），但 pack 源里还没写——**一次写全六岗**（本轮只审查核岗的语义，但 toolFace 六件是同一份调研产物，一起落不增加成本；若 worker 判定其它五岗 toolFace 需要额外论证，允许只落审核岗并留其余五岗给后续，但要在 notes 里写明取舍）。
- 技能内联契约（`lib/pack-manifest.js`）：`skills[] = {name, description, content}`，单件 `content` ≤ 64KiB（`maxSkillBodyChars`），全 pack 聚合 ≤6MiB（`maxSkillPackChars`）；`skills[].provenance = {kind, origin, revision, license}`（vendor 时 required，revision 必须是 40 位 commit，license 是 SPDX id）；`agents[].resources.skills` 只能引用 pack 自己声明的技能名。
- 铸造前置闸：`cast_fleet_template.py` 对 tide 编制跑 `validateTideTopology`（PAAS_ROOT 指向含 `server/tide-topology.js` 的检出）；`--check` **不跑** prevalidation，只有真铸造路径跑。所以收口必须至少真铸一次（或跑 `scripts/test_tide_build_gate.py` 的 7 例，它内含真铸造）。
- en 覆盖：`python3 tooling/check_en_coverage.py <manifest>`（`skills['<name>'].description` 在 `i18n.en.skills` 里是义务——新增两件技能后 en 副轨必须补两条描述，否则 `official_en_coverage_incomplete`）。
- fleet 模板：`tide/tide-coding-fleet/template.json` 的审核岗成员 `cadence.promptTemplate` 是成员每轮真正收到的文本；`cast.json` 的 i18n 四语描述同步。当前 fleet 包 `--check` 是绿的。
- **fleet-packs 仓当前分支状态**：`tide/pack-v2` 有未提交的 manifest toolFace 回填（12 行改动，2026-12-11 12:58）——那是并行会话的在途工作。本 change 的 worktree 从 **origin/main**（80bd446）起；若需要那段 toolFace 改动，按本 design 的写法重写进 template.json，**不要去 cherry-pick 或碰那条脏分支**。

### paas-tide（运行时）

- `server/tide-topology.js`：`TIDE_PERMISSION_ROLES`（六岗 id）、`TIDE_RUNTIME_PRESETS`（conductor/worker/gate 三车道；`gate = [tide-reviewer, tide-verifier]`）、`TIDE_ROLE_TOOLS`（**duty 级工具面上限**，`:37-44`；审核岗现在是 `["memory_query","memory_read_page"]`）、`TIDE_SKILL = "tide-openspec-workflow"`（每岗 `resources.skills` 必须包含它——是 includes 检查，可以加不会减）。
- `validateTideTopology` 的双向判据：角色 `mcpTools` 的每个叶必须 ⊆ pack 级 `allowTools` 且 ⊆ `TIDE_ROLE_TOOLS[role]`，超出报 `TIDE_ROLE_MCP_TOOLS_WIDEN`；每岗必须保留 `memory_query`/`memory_read_page`。
- **留痕通道现状（真 bug 的实证）**：`lib/wave-ledger.js::recordReview`（`gitee/main` `:528`）是纯导出函数，`grep -rn recordReview server/ facet/ lib/ scripts/ | grep -v test` 零生产调用者——console wave 块的 `blocked = listReviews(...).filter(verdict==="block")`（`facet/fleets-routes.js:234`）永远读不到新行。**本 change 选 A**：结论写 fd-memory，`recordReview` 的 HTTP 化挂账 block B（不实施）。
- 工具面物化：`agent-runner/harness/acp-config-dir.js::TOOL_FACE_RULES.review`（`:243`）= allow `[]` / deny `["Edit","Write","NotebookEdit","Bash(git push *)"]`；`compose-acp.js` 在 `materializeAcpWorkspace` 末尾 `applyToolFaceSettings(workspace, toolFace)`（`:232-237`）。dsh 车道（非 ACP harness）对 `resources.toolFace` **没有消费点**——声明了也不报错、不执行；这是已知边界，notes 里写明。
- ACP 技能树物化：`compose-acp.js:210` 调 `writeSkillTree`，支持 `{body, files, frontmatter}` 全树——**vendor skill 若带 `files[]`，ACP 车道能落盘**（2026-12-08 调研时的「ACP 只落 SKILL.md」已过时；ponytail-review 与 OCR delegate 都是纯文本，不受影响）。

## Goals / Non-Goals

**Goals:**
- 审核岗能像一把真 review 一样审「代码质量」，并保持既有 spec/硬约束两维。
- 留痕承诺与通道一致（不再承诺不存在的 `recordReview`）。
- 编制改动一次铸造过全部闸（topology / pack manifest / en 覆盖 / 红线扫描）。
- 本次调研的每条锚点都写进本文件——下一个 agent 改审核岗不需要重读四层源码。

**Non-Goals:**
- 不实现 `recordReview` 的 HTTP/MCP 暴露（block B）。
- 不装 `ocr` 进镜像（独立 change）。
- 不改验证岗与 gate 判定。

## Decisions

### D1 vendor 两件技能内联，provenance pin 到 commit

**选择**：`ponytail-review`（MIT, `DietrichGebert/ponytail@14f133a3…`）与 `ocr-code-review-delegate`（Apache-2.0, `alibaba/open-code-review@6bb0753a…`）内联进 pack。
**理由**：pack 契约只允许引用自己声明的技能；内联让技能随 pack 版本走、跨机器一致；两者都是纯文本，无 scripts 依赖物化。
**备选**：放宽 pack 校验引用宿主技能——被否（供应链与审校问题）。

### D2 OCR 选 delegate 不选 native

**选择**：delegate 模式（OCR 只做确定性选文件/规则匹配，审阅走 host agent 自己的模型）。
**理由**：native 模式需要 OCR 自己的 LLM provider/key（第二套计费面，与平台模型通道分裂）；delegate 零额外凭据。
**备选**：native——被否（分裂计费面）。

### D3 留痕走 fd-memory（方案 A）

**选择**：`tide-reviewer` 的 `TIDE_ROLE_TOOLS` 与 pack `mcpTools` 同增 `memory_write_page`；结论写 `tide/<wave>/review/<change>` 页。
**理由**：零新工具面、单点改动、与其它岗的记忆纪律一致；console 的 `blocked` 计数暂不恢复（透明降级，写进 notes）。
**备选**：`recordReview` 接 HTTP + `fleet` MCP 工具叶（方案 B）——需要动 `server/fleet-mcp.js` TOOLS、`agent-runner/fleet-bridge-rows.js::FLEET_BRIDGE_SERVER_TOOLS` 与 `DEFAULT_ROLE_TOOLS.reviewer` 三处，bridge 面收窄语义要重新论证；收益（SQLite 表可被 console 直读）当前不值得。**挂账，不实施。**

### D4 ocr CLI 缺失时降级而非失败

**选择**：技能正文写死降级路线：「`command -v ocr` 失败 → 按本技能 Step 1 的文件选取纪律（preview 面）逐文件自审，报数里写明 `ocr-unavailable`」。
**理由**：cell 镜像当前无 `ocr`（Dockerfile 无此安装）；技能先上、镜像后补，是透明降级而非假绿。

## Risks / Trade-offs

- **两处一致闸**：topology 与 pack 差一处就红——这正是设计意图（防「包里新、运行时旧」）。worker 必须两处同改。
- **origin/main 的 `--check` 红**：必须先修 `skills` 漂移（把 `tide-openspec-workflow` 搬回 template 的 `skills[]`），这是本 change 任务 1.1 的一部分。
- **cast 真铸造会写 manifest.json**：worker 规则「不 commit」照旧；产物留在工作树，由收尾步（steward/operator）审阅提交。
