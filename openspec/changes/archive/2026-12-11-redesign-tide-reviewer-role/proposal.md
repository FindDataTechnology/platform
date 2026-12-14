# 审核岗改造为真正的 code review 岗（接入 ponytail-review + OCR delegate，接上留痕通道）

## Why

潮汐审核岗（`tide-reviewer`）的名字是 review，干的却只是「spec 一致性 + 四条工作区硬约束」的结构对拍——**代码本身的好坏（bug、安全、边界、可测性、过度设计）无人审**。2026-12-11 调研确认四条缺口，全部有代码实证：

1. **岗位定义没有 code review**：`fleet-packs/tide/tide-coding-roles/template.json` 的 persona 只写两个维度；技能清单只有 `tide-openspec-workflow` 一件。用户点破了这个错位。
2. **留痕通道悬空（真 bug）**：persona 写「每次表态 MUST 调 `recordReview` 落库」，但 `recordReview` 是 `paas-tide/lib/wave-ledger.js` 的纯导出函数——**全仓零生产调用者**（只有 workbench/console 读它的表）。控制台 wave 块「blocked 计数」因此永远为 0。这与工作区「写面承诺了不存在的通道」的历史病灶同型（构造师 v23）。
3. **skill 生态现成**：ponytail-review（MIT，本地已装）与 alibaba/open-code-review 的 delegate skill（Apache-2.0，59k★，`ocr delegate` 只做确定性选文件/规则匹配、审阅由 host agent 模型完成，无需额外 LLM key）正好补「代码质量」这一维；OCR 的「确定性工程 × agent 混合」直接治「大 diff 偷工减料、行号漂移、质量抖动」。
4. **机制缺口**：改 tide 编制没有专用 skill（见姊妹 change `add-tide-pack-change-skill`），每次都要现场把四层源码重查一遍——本 change 的调研过程本身就是证据。

## What Changes

### 一、pack 面（fleet-packs 仓，`tide/tide-coding-roles` + `tide-coding-fleet`）

- `template.json`：
  - `skills[]` 增两件 vendor 技能，**内联正文**（pack 契约只允许引用自己声明的技能）：
    - `ponytail-review`：源 `github.com/DietrichGebert/ponytail`，`revision: 14f133a35df6c6e629faaec19135c0aa79d05665`（blob `a50e3ac6`），MIT；
    - `ocr-code-review-delegate`：源 `github.com/alibaba/open-code-review`，`revision: 6bb0753a002fc6277ddb93be8980cba580362eab`（blob `594a4e18`），Apache-2.0；正文取自 `skills/open-code-review-delegate/SKILL.md`，头部补「`ocr` CLI 可能不在镜像 —— 不可用时降级为按本技能的文件选取纪律逐文件自走，报数里写明降级」。
    - 两件均带 `provenance: {kind: "vendor", origin, revision, license}`（pack-manifest `skillProvenanceErrors` 校验）。
  - `agents[tide-reviewer].persona` 改三维：①spec 一致性（原样保留）；②**代码质量**（ponytail-review 纪律：每条发现必须带「具体输入→错误结果」、must-fix/should-fix 分级、禁 consider 式空话）；③四条工作区硬约束（原样）。「留痕」段改走可达通道（见下）；`reviews_passed`/`reviews_blocked` 槽位保留。
  - `agents[tide-reviewer].resources.skills` 增两件；`resources.mcpTools["fd-memory"]` 增 `memory_write_page`（留痕通道）。
  - `agents[tide-reviewer].resources.toolFace = "review"`（只读档，`TOOL_FACE_RULES.review` 已存在：禁 Edit/Write/NotebookEdit/`git push`）。
- `tide-coding-fleet/template.json`：审核岗成员 `promptTemplate` 同步三维与留痕通道（成员每轮真正收到的是它，不是 persona）；`cast.json` i18n 的 en/ja/es/fr 描述同步。
- 铸造：`python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check` 与 `tide-coding-fleet --check` 均 CHECK OK 后重铸两个 manifest，并跑 `validate_manifest.py` 真校验器 + `check_en_coverage.py`（en 覆盖含 `skills[...]` 条目）。

### 二、运行时面（paas-tide 仓）

- `server/tide-topology.js`：`TIDE_ROLE_TOOLS["tide-reviewer"]` 增 `memory_write_page`（与 pack 双处一致，缺一处 `validateTideTopology` 即红）。
- **留痕通道二选一（本 change 选 A，B 为备选）**：
  - **A（选）**：审核结论写 fd-memory shared 分区（`tide/<wave>/review/<change>` 页，`verdict` + `reasons[]` + 证据指针）。理由：`memory_write_page` 已在 pack allowlist 与 duty 面内，零新工具面；修 `recordReview` 的 HTTP/MCP 暴露是更大的面（见 Non-goals）。
  - **B（备选，不实施）**：给 `recordReview` 接一个 `POST /api/fleets/waves/:wave/reviews` 路由 + `fleet` MCP 工具叶 `record_review`。被否原因：改 `fleet-mcp` TOOLS 与 `FLEET_BRIDGE_SERVER_TOOLS` 两处 + bridge 面收窄语义要重新论证，收益（落 SQLite 表供 console 直读）在当前阶段小于成本。
- persona 与 `promptTemplate` 中「`recordReview`」字样删除，改为「结论写 fd-memory `tide/<wave>/review/<change>` 页；打回理由不得为空」。

### 三、验收（可离线判的）

- 负例：template 只改 persona 不改 `resources.skills` → `cast --check` 红且点名 drifted `agents`。
- 负例：topology 只改 pack 不改 `TIDE_ROLE_TOOLS` → `validateTideTopology` 报 `TIDE_ROLE_MCP_TOOLS_WIDEN`。
- 正例：两处齐 → `cast --check` OK + `validateTideTopology` 绿。
- skill 正文红线扫描（`skill_redline_scan.py`）零命中；两件 vendor 技能的 `provenance` 过 `skillProvenanceErrors`。

## Non-goals

- **不修 `recordReview` 的 SQLite 写面**（方案 B 挂账）：console 的 blocked 计数仍读不到新审核——留痕在 fd-memory，这是透明降级，notes 里写明。
- **不把 `ocr` CLI 装进 cell 镜像**：镜像变更属独立 change（Dockerfile pin 安装 + 镜像 smoke）；本 change 的技能正文内置「不可用即降级」纪律。
- 不改 `tide-verifier`/其它五岗；不改 gate 判定语义。
- 不发布 pack（发布走上架通道，出片前跑 `fd-build-channel` 判路——留给收尾步）。

## Capabilities

### New Capabilities

- `tide-review-role`：审核岗的三维审查契约（spec 一致性 / 代码质量 / 工作区硬约束）、只读工具面、留痕通道可达性。

## Impact

- **代码**：`fleet-packs/tide/tide-coding-roles/{template.json,cast.json}`、`fleet-packs/tide/tide-coding-fleet/{template.json,cast.json}`、`paas-tide/server/tide-topology.js`。
- **数据**：fd-memory shared 分区新增 `tide/<wave>/review/<change>` 命名空间；无库表迁移。
- **风险**：①两个 pack 的 `manifest.json` 是派生件——worker 必须走 cast 重铸，禁止手改（`tide-pack-build` spec 的首条要求）；②`ocr` 不在镜像时技能降级为纯纪律，质量下限靠 ponytail-review 正文兜住；③pack `skills[].content` 总长上限 6MiB、单件 64KiB——两件 vendor 共约 17KB，远低于上限；④fleet-packs 仓当前分支 `tide/pack-v2` 有未提交改动（含 toolFace 回填），worktree 必须从 `origin/main` 或该分支的最新干净提交起，禁止在其上叠加。
- **跨仓**：本 change 是 `--repos` 成对派发（left=paas-tide worktree，right=fleet-packs worktree），单边落地即 blocked(unpaired_cross_repo)。
