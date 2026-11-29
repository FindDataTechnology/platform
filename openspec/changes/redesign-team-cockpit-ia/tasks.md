# Tasks

## 1. 前置与基线

- [x] 1.1 确认在途 change 状态：`openspec list` 中 `loading-state-sweep` 与 `copilot-per-surface` 已合入或明确不冲突；验证：两者在 `FleetsPage.tsx` 的改动点（加载骨架、页头副驾入口、空态 AI 起草）在重排后仍存在。
- [ ] 1.2 抓重排前基线：`npx playwright test e2e/fleets.spec.js e2e/fleet-hub.spec.js e2e/fleet-ops-canvas.spec.js`；记录当前通过数与既有 testid 清单（`grep -o 'data-testid="[^"]*"' web/src/pages/FleetsPage.tsx | sort -u > /tmp/cockpit-testids.before`）。
- [x] 1.3 更新词汇表/文档：在 `docs/` 对应团队文档补充「团队档案 / 结构 / 协作 / 共有资源」四个稳定词与三段式骨架说明；验证：文档中的词与 i18n key 同名同义。

## 2. 抽出编导面板（行为不变的纯搬移）

- [x] 2.1 把 `FleetsPage` 内联的编导面板 JSX 抽为 `web/src/components/fleet/FleetOrchestrationPanel.tsx`，props 与原内联区一致（orchestration、design 状态与回调由页面注入）；验证：`e2e/fleet-ops-canvas.spec.js` 重排前跑一次全绿，作为搬移基线。
- [x] 2.2 搬移后在原位渲染抽出的组件；验证：同一 e2e 重跑全绿（红绿对照），且 `git diff` 仅搬移无逻辑改动。

## 3. 三段式骨架与页头动作收口

- [x] 3.1 驾驶舱容器改为命名区域的三段式网格（header / main+rail / footer），底部区默认折叠为一行摘要；验证：`FleetsPage` 渲染后 header、canvas、rail、footer 四个区域同时存在（e2e 断言 `data-testid="cockpit-header|fleet-canvas|team-profile-rail|cockpit-footer"`）。
- [x] 3.2 页头动作收口：常显仅保留 `建岗` 与 `开始/暂停`，其余团队级动作进「更多」菜单且沿用原 testid；验证：`diff /tmp/cockpit-testids.before` 无缺失，e2e 点开菜单后原动作可点。
- [x] 3.3 拍板计数并入页头状态行（有未决显示「等你 N 件」并可展开，无未决显示「队列已清空」且可查历史）；验证：e2e 两种状态各断言一次，点击直达批复操作。
- [x] 3.4 层级约束落地：加一条检查（脚本或 grep 断言）——`FleetsPage` header 区不得直接调用 `memberAction(`；验证：故意在 header 加一行即判红，删除即绿。

## 4. 团队档案右栏

- [x] 4.1 新增 `web/src/components/fleet/TeamProfileRail.tsx`：三节壳（结构/协作/共有资源）+ 每节折叠与独立错误/重试 UI；验证：组件单测或 e2e 注入单节失败，断言仅该节报错、其余节与画布正常。
- [x] 4.2 结构节接入既有结构树与 `FleetRoleTrail`；协作节接入 `FleetOrchestrationPanel` 与 `FleetConfigBar`；共有资源节接入 `FleetCapabilityPanel`、`FleetCredentialPack` 与团队记忆入口（打开既有 `MemoryDrawer`）；验证：e2e 断言三节标题必现，且各节内容容器挂载。
- [x] 4.3 表现节复用 `AgentSpecSheet`（compact）：已发布呈现与目录同源摘要，未发布呈现发布入口；验证：e2e 分别断言已发布/未发布两种形态，未发布不渲染空卡。
- [x] 4.4 独立降级与"空≠读不到"：把三节的失败态与空态分别渲染并断言可区分（读不到给原因与重试，空给「未声明/尚无」）；验证：e2e 注入失败与空两种载荷各一次。

## 5. 响应式

- [x] 5.1 `lg` 以下右栏列宽归零、`TeamProfileRail` 转为可召出的抽屉，内容保持挂载（不卸载、不清空已加载态）；验证：e2e 设窄视口，断言画布可见、抽屉入口存在；展开后三节内容与宽屏一致；收起后数据仍可即刻呈现（无重新加载骨架）。

## 6. i18n 五语

- [x] 6.1 在 `web/src/locales/{zh-CN,en,es,fr,ja}/common.json` 增加 `fleets.cockpit.*`、`fleets.rail.*`、`fleets.more`、`fleets.decisions.empty` 等新 key，五语一次性补齐；验证：`node scripts/check-locale-parity.mjs`（若存在）或对应 locale 测试通过，无缺失 key。

## 7. 集成验收

- [ ] 7.1 全量相关 e2e：`npx playwright test e2e/fleets.spec.js e2e/fleet-hub.spec.js e2e/fleet-ops-canvas.spec.js e2e/fleet-console.spec.js e2e/team-directory.spec.js`；验证：全绿，且与 1.2 基线相比无删除断言（只允许"先打开菜单"类增量）。
- [x] 7.2 真机验收（demo 部署，真身份）：宽屏与窄屏各走一遍——进驾驶舱、点岗位开检查器、展开三节、打开更多菜单、发布入口、底部展开；验证：截图与读数记录在 `.scratch/redesign-team-cockpit-ia/`，三段在首屏可见、无假空态。
- [x] 7.3 回归自检：确认 `loading-state-sweep` 的加载骨架与 `copilot-per-surface` 的页头副驾/空态 AI 起草在重排后仍工作；验证：对应 e2e 或真机读数各一条。

## Workflow follow-up

- 本 change 完成后按项目流程归档并在归档前 `openspec validate --change redesign-team-cockpit-ia --strict`。
- 出片/滚 tag 后按 `docs/runbooks/` 对账线上版式（本变更只动 web）。
