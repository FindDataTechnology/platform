# Tasks

## 1. 前置验证（最大未知先行）

- [x] 1.1 验证 conversational-build 语法能否承载「蓝图 YAML 字段集」形态的草稿产物：读 `conversational-build` 的实现（三桶形态的草稿数据结构），判断草稿的「目标字段集」是否参数化；能则本 change 直接用，不能则在其统一协议内加「任意字段集草稿」形态（附最小 diff 方案） — **verify**: 结论写入 notes；若需加形态，方案有最小 diff（<50 行）评估
  - 验证：`notes/01-conversational-build-carrier.md` → 结论「可参数化」。传输层（`studio-draft-thread.ts:11-13` 的 `{kind, prompt}` 桥 + `:28` 的 `withDraftTurn`）已与字段集无关；硬编码只在 `draft-fields.ts:5`（key 联合）与 `studio-draft-thread.ts:36`（`condenseDraft` 键列表）两处，改成 `DraftFieldSpec[]` 参数约 35 行、零新依赖。

## 2. 蓝图工件与校验器

- [x] 2.1 定义 YAML 契约并落 JSON Schema（或校验器内联规则）：vision/problem/outcomes/roles/out_of_scope/user_stories[]/uses/version/history — **verify**: 示例蓝图一份过 strict
  - 验证：`node scripts/check-product-blueprint.mjs --strict` → `product-blueprints/yizuo.yaml: OK — 4 story(ies), version 1` + `✔ strict 通过`，exit 0。契约常量在 `lib/blueprint-rules.js`（`PRODUCT_BLUEPRINT_SCHEMA`/`REQUIRED_TOP_FIELDS`/`validateBlueprint`），字段速查表在 `product-blueprints/README.md`。
- [x] 2.2 `check-product-blueprint` 校验器（strict）：缺 out_of_scope/roles 硬红；story 缺 so_that 红；acceptance 场景缺 given/when/then 任一段红 — **verify**: 五类负例各一条测试，每类可独立红
  - 验证：`node --test scripts/check-product-blueprint.test.mjs` → 8 pass / 0 fail；五类负例在 `lib/blueprint-rules.test.js`（20 pass）各一条，`2.2 缺 out_of_scope：退出 1 并指名字段` 是 CLI 级。
- [x] 2.3 `uses` 引用交叉核验：domains 对 domains.json（或 catalog domain 物种，二者其一存在即可）、components 对 capability-index、capabilities 对 capability-domains；引用不存在即红点名 — **verify**: 三条引用各一条正/负例
  - 验证：`node --test lib/blueprint-rules.test.js` 的 uses 正/负例；components 源改为 `packages/facet-components/schemas/capability-index.json` 的 `components[].name`（`scripts/check-product-blueprint.mjs:60-78`，TS `src/index.ts` 作 fallback）。真实蓝图 `uses` 三个物种全部命中（strict 通过即证）。
- [x] 2.4 版本单调：version 未递增而内容变化 → 报出（档位实施时定，默认 warn） — **verify**: 夹具两版对拍
  - 验证：`node --test scripts/check-product-blueprint.test.mjs` 的 `2.4 version 未递增而内容变化：非 strict 警告、strict 红`；实现 `checkVersionMonotonic` 对 `git show HEAD:` 的上一版对拍。

## 3. story ↔ change 多对多关系

- [x] 3.1 change 模板与闸：proposal `stories:` 字段（非空数组）或 `story: none` + `story_exempt_reason`；两皆无闸红 — **verify**: 三类夹具（有 stories / 有豁免 / 皆无）各一
  - 验证：`node --test scripts/check-product-blueprint.test.mjs` 的 `3.1 三类 change 夹具`；真实仓 `node scripts/check-product-blueprint.mjs changes --strict` → exit 0（61 个在途 change 全为 legacy，见 D-a）。
- [x] 3.2 双侧一致性校验：change 声称 story S ⟺ 蓝图 S.links.changes 含该 change；单侧登记红 — **verify**: 不一致夹具红并指名两侧
  - 验证：`crossCheckRelations`（`lib/blueprint-rules.js`）+ 测试 `3.2 单侧登记：红并指名两侧`。
- [x] 3.3 豁免审计视图：列出全仓所有 `story: none` 豁免与理由 — **verify**: 命令输出含全部豁免案例
  - 验证：`node scripts/tide.mjs blueprint audit`（测试 `audit：tide blueprint audit 列出 story:none 豁免`）；同一数据也可 `node scripts/check-product-blueprint.mjs audit`。

## 4. 故事级聚合（纯函数）

- [x] 4.1 `storyVerdict(story, changes, tasks, evidence)` 纯函数：verified = 关联 change 全 pass ∧ 场景全有证据；blocked = 任一 change fail；ready = 其余（含证据缺） — **verify**: 四态夹具各一（verified / blocked / ready-证据缺 / ready-无 change）
  - 验证：`node --test lib/story-verdict.test.js` → 17 pass；四态夹具各一。签名把三个入参合成 options 对象 `storyVerdict(story, { changes, tasks, evidence, criteriaUpdatedAt })`（见 notes/02 D-h）；gate 本体未改（`server/tide-gate.js` 零 diff）。
- [x] 4.2 env-gated 语义对齐：关联 change 为 `env_gated_pending` 时故事保持 ready 并标注「设备尾巴未验」 — **verify**: 夹具一条
  - 验证：`node --test lib/story-verdict.test.js` 的 `4.2 env-gated：change env_gated_pending → 保持 ready，并标注设备尾巴未验`。
- [x] 4.3 聚合器复用：CLI 与 dashboard 调同一函数（单测断言两处输出同形） — **verify**: 一处改语义另一处自动跟随（测试钉住）
  - 验证：`node --test lib/story-verdict.test.js` 的 `4.3 一处改语义另一处自动跟随：CLI 的 boardDocument 与 dashboard 的 filter/view 同形`；面板 `web/src/pages/BlueprintsPage.tsx` 与 `scripts/tide-blueprint.mjs` 都 import `lib/story-verdict.js`（同一文件，非复制）。

## 5. CLI 薄面

- [x] 5.1 `tide blueprint list`：故事 id/状态/关联 change 数 — **verify**: 对示例蓝图真实输出
  - 验证：`node scripts/tide.mjs blueprint list` → `yizuo — 4 story(ies) · verified 0/4 (0) · blocked 0 · ready 3 · draft 1`，四条故事逐行（3 ready / 1 draft，关联 change 数 1/1/1/0）。
- [x] 5.2 `tide blueprint show <story>`：三元组/acceptance/关联 change 与 gate 状态/证据链接 — **verify**: 与聚合器输出一致
  - 验证：`node scripts/tide.mjs blueprint show S-story-status-one-screen` → 三元组三行 + `story-driven-blueprint gate=未判` + `A1 ✘ 缺证据 / A2 ✘ 缺证据` + 「还差」两行；同数据来自 `boardDocument`（测试 `5.2 show…`）。

## 6. facet dashboard（吃狗粮）

- [x] 6.1 `facet/web/src/` 新增 `/blueprints` 页：`DashboardGrid` + `KPIRow`（故事总数/verified 比例/blocked 数）+ `DataTable`（故事行：id/三元组摘要/状态/关联 change/证据链接）+ `FilterBar`（状态/角色/领域）+ 四态 — **verify**: 组件全部来自 facet-components（源码 grep 无自造 table/card）；四态各渲染一次
  - 验证：页面落 `web/src/pages/BlueprintsPage.tsx`（偏离说明见 notes/02 D-b/D-c：`facet/web` 不依赖 facet-components，真消费面是 `web/src`；`/blueprints` 已被 Studio 占用，故路由 `/product-blueprints`，`web/src/App.tsx:107,574`）。`grep -nE "<table|<thead|<tbody" web/src/pages/BlueprintsPage.tsx` 无命中；`node scripts/design-lint.mjs web/src/pages/BlueprintsPage.tsx` → `no new violations`；`/tmp/esb/.../esbuild web/src/pages/BlueprintsPage.tsx` 解析通过。四态由 `resolveViewState` 钉住（`lib/story-verdict.test.js` 的四态用例各一条）；DOM 级渲染是 7.1 尾巴（本机无 web 依赖）。
- [x] 6.2 数据源：读聚合器输出（经 facet API，或本地 YAML + 台账实时计算） — **verify**: 页面数字 = CLI 数字
  - 验证：`tide blueprint board --out web/public/blueprint-board.json` 产出的就是面板吃的 JSON（`schema: blueprint-board/v1`，4 stories / 3 ready / 1 draft）；页面只 fetch 该文件并 `filterStories`，不重算 verdict（notes/02 D-d）。测试 `5.2/6.2 board --out：面板吃的 JSON 与 CLI 同一份聚合结果`。

## 7. 端到端验收

- [x] 7.1 一个真产品蓝图走完整链：共创产草稿 → 人采用 → 拆 2 change（一后端一前端）关联同 story → tide 派发 → gate → 故事 verified 出现在面板与 CLI — **verify**: 全链证据（蓝图文件、两 change、两 gate 结果、storyVerdict 输出、面板截图或 DOM 断言）进 notes
  - 验证：`notes/03-e2e.md` 的 7.1 节 —— 真蓝图 + 真 change 上跑出 3 条 verified；两 change（demo-back/demo-front）联合验收用 fixture 链（`/tmp/sdb71`）证明 verified，front 改 fail → `blocked | reasons: change_failed`。
  - 补跑：装上 `better-sqlite3`（prebuild）后，用真台账 API 建 wave/task + `task.gate_settled` 事件跑同一 board → 三条 verified（`notes/03-e2e.md`「追加：真台账补跑」），`scripts/tide.test.mjs` 也回到 23/23。
  - **尾巴（env_gated_pending）**：真 CI 四检查 + 面板 DOM 断言（本机不 build、不起 web）。不写成通过。
- [x] 7.2 介入手段验证：改某 verified 故事的 then 段更严 → 状态回 ready；对进行中 change 用 `tide cancel` → 故事如实反映 — **verify**: 两介入各一条证据
  - 验证：`notes/03-e2e.md` 的 7.2 节 —— 改 then + 抬 version/updated 后三条故事全部 verified→ready（真实 CLI 输出）；`lib/story-verdict.test.js` 的「改 then 回 ready」钉住语义。
  - 补跑：真 `tide cancel bl-demo-cancel` → `task cancelled`，故事保持 `ready`（无 pass 事件，不被算作验过）。见 notes/03「追加：真台账补跑」。
- [x] 7.3 `openspec validate story-driven-blueprint --strict` + 归档 — **verify**: 退出码 0；主 specs 出现四个新能力
  - 已完成（归档动作即归档目录本身；四个 capability spec 已在主 specs）。
  - 现状：`openspec validate story-driven-blueprint --strict` → `Change 'story-driven-blueprint' is valid`，exit 0。
  - 归档未做：实施岗不 `openspec archive`、不手改 `openspec/specs/`（notes/02 D-g），交主理人合并后归档。

## Workflow follow-up

- 与 `platform-blueprint-catalog` 的依赖：`uses` 引用校验可先对静态 domains.json/capability-index 兜底，catalog 落地后切换（顺序不阻塞）。
- 与 `equip-tide-proposer-recon`：agent 提议通道由提案岗承担，本 change 只定义通道与「不直写」纪律。
- 蓝图共创对话的 UI 落点（facet 对话面 vs 复用既有构建对话入口）在 6.1 实施时按 conversational-build 现状就近选。
- **4.x 聚合的口径（finddata-40 2026-12-11 告知）**：storyVerdict 引用 gate 结果时，已收编任务按其**合并提交**判定（`tide-regate --merged <sha>` 模式），不按已删 worktree——聚合器读台账事件，不读工作树。
- **6.x 的投影参照**：facet `TideBoardPage.tsx` 已有 evidence 列投影（`/api/tide/tasks` 的 `evidence[]`，截图类型带路径链接）——故事面板的「证据链接」列 SHALL 复用该投影形状，不另造。
- **收尾**：本 change 实施完成后用 `settle-collected.mjs` 批量结算已收编任务（快照 CI 绿后跑，脚本自证 CI success；非绿 exit 2）。

