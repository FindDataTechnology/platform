# Tasks

## 1. 前置验证（最大未知先行）

- [ ] 1.1 验证 conversational-build 语法能否承载「蓝图 YAML 字段集」形态的草稿产物：读 `conversational-build` 的实现（三桶形态的草稿数据结构），判断草稿的「目标字段集」是否参数化；能则本 change 直接用，不能则在其统一协议内加「任意字段集草稿」形态（附最小 diff 方案） — **verify**: 结论写入 notes；若需加形态，方案有最小 diff（<50 行）评估

## 2. 蓝图工件与校验器

- [ ] 2.1 定义 YAML 契约并落 JSON Schema（或校验器内联规则）：vision/problem/outcomes/roles/out_of_scope/user_stories[]/uses/version/history — **verify**: 示例蓝图一份过 strict
- [ ] 2.2 `check-product-blueprint` 校验器（strict）：缺 out_of_scope/roles 硬红；story 缺 so_that 红；acceptance 场景缺 given/when/then 任一段红 — **verify**: 五类负例各一条测试，每类可独立红
- [ ] 2.3 `uses` 引用交叉核验：domains 对 domains.json（或 catalog domain 物种，二者其一存在即可）、components 对 capability-index、capabilities 对 capability-domains；引用不存在即红点名 — **verify**: 三条引用各一条正/负例
- [ ] 2.4 版本单调：version 未递增而内容变化 → 报出（档位实施时定，默认 warn） — **verify**: 夹具两版对拍

## 3. story ↔ change 多对多关系

- [ ] 3.1 change 模板与闸：proposal `stories:` 字段（非空数组）或 `story: none` + `story_exempt_reason`；两皆无闸红 — **verify**: 三类夹具（有 stories / 有豁免 / 皆无）各一
- [ ] 3.2 双侧一致性校验：change 声称 story S ⟺ 蓝图 S.links.changes 含该 change；单侧登记红 — **verify**: 不一致夹具红并指名两侧
- [ ] 3.3 豁免审计视图：列出全仓所有 `story: none` 豁免与理由 — **verify**: 命令输出含全部豁免案例

## 4. 故事级聚合（纯函数）

- [ ] 4.1 `storyVerdict(story, changes, tasks, evidence)` 纯函数：verified = 关联 change 全 pass ∧ 场景全有证据；blocked = 任一 change fail；ready = 其余（含证据缺） — **verify**: 四态夹具各一（verified / blocked / ready-证据缺 / ready-无 change）
- [ ] 4.2 env-gated 语义对齐：关联 change 为 `env_gated_pending` 时故事保持 ready 并标注「设备尾巴未验」 — **verify**: 夹具一条
- [ ] 4.3 聚合器复用：CLI 与 dashboard 调同一函数（单测断言两处输出同形） — **verify**: 一处改语义另一处自动跟随（测试钉住）

## 5. CLI 薄面

- [ ] 5.1 `tide blueprint list`：故事 id/状态/关联 change 数 — **verify**: 对示例蓝图真实输出
- [ ] 5.2 `tide blueprint show <story>`：三元组/acceptance/关联 change 与 gate 状态/证据链接 — **verify**: 与聚合器输出一致

## 6. facet dashboard（吃狗粮）

- [ ] 6.1 `facet/web/src/` 新增 `/blueprints` 页：`DashboardGrid` + `KPIRow`（故事总数/verified 比例/blocked 数）+ `DataTable`（故事行：id/三元组摘要/状态/关联 change/证据链接）+ `FilterBar`（状态/角色/领域）+ 四态 — **verify**: 组件全部来自 facet-components（源码 grep 无自造 table/card）；四态各渲染一次
- [ ] 6.2 数据源：读聚合器输出（经 facet API，或本地 YAML + 台账实时计算） — **verify**: 页面数字 = CLI 数字

## 7. 端到端验收

- [ ] 7.1 一个真产品蓝图走完整链：共创产草稿 → 人采用 → 拆 2 change（一后端一前端）关联同 story → tide 派发 → gate → 故事 verified 出现在面板与 CLI — **verify**: 全链证据（蓝图文件、两 change、两 gate 结果、storyVerdict 输出、面板截图或 DOM 断言）进 notes
- [ ] 7.2 介入手段验证：改某 verified 故事的 then 段更严 → 状态回 ready；对进行中 change 用 `tide cancel` → 故事如实反映 — **verify**: 两介入各一条证据
- [ ] 7.3 `openspec validate story-driven-blueprint --strict` + 归档 — **verify**: 退出码 0；主 specs 出现四个新能力

## Workflow follow-up

- 与 `platform-blueprint-catalog` 的依赖：`uses` 引用校验可先对静态 domains.json/capability-index 兜底，catalog 落地后切换（顺序不阻塞）。
- 与 `equip-tide-proposer-recon`：agent 提议通道由提案岗承担，本 change 只定义通道与「不直写」纪律。
- 蓝图共创对话的 UI 落点（facet 对话面 vs 复用既有构建对话入口）在 6.1 实施时按 conversational-build 现状就近选。
- **4.x 聚合的口径（finddata-40 2026-12-11 告知）**：storyVerdict 引用 gate 结果时，已收编任务按其**合并提交**判定（`tide-regate --merged <sha>` 模式），不按已删 worktree——聚合器读台账事件，不读工作树。
- **6.x 的投影参照**：facet `TideBoardPage.tsx` 已有 evidence 列投影（`/api/tide/tasks` 的 `evidence[]`，截图类型带路径链接）——故事面板的「证据链接」列 SHALL 复用该投影形状，不另造。
- **收尾**：本 change 实施完成后用 `settle-collected.mjs` 批量结算已收编任务（快照 CI 绿后跑，脚本自证 CI success；非绿 exit 2）。

