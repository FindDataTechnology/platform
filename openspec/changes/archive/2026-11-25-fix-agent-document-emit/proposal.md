# Proposal

## Why

单角色智能体（`kind: "agent"` 文档）在供给域 Studio 上**没有任何能完成的出口**。
`add-supply-studio-migration`（W2）把创作面从壹座搬到谦面，但两个「发射口」按钮
（发射为预设 / 发射为草稿）打的是 `/api/agent/presets` 与 `/api/pack-drafts`——
这两条路由只存在于壹座的 cell 进程（`server.js:556/594`），谦面进程从未挂载
（`facet/studio.js` 只挂 blueprint 路由）。生产实测：`POST /api/agent/presets`
在 facet 404、在 platform 401。

同时 `/studio` 在壹座已退役为跨域重定向（`App.tsx` `StudioRouteRedirect`），所以
`AgentStudioPage` 今天**只**在谦面渲染——那两个按钮不是「有时失效」，是**永远 404**。

团队文档不受影响：它走 `createBlueprintRoutes` 的 approve→cast→publish，facet 有
进程内 publisher，这条路是通的。缺的只是 agent 文档被设计 D1 一刀切掉了铸造车道
（`agent-builder-workspace` 设计 D1：「agent 型文档永无 approve/cast 按钮」），
而那条判定的真实意图是「agent 文档没有试跑/签字链」——不是「agent 文档不能出包」。

代价：只有谦面身份的创作者（供给域目标用户，不持有壹座账号）**无法发布任何
单角色智能体**，而市场里已有 `category: "agent"` 的包（`G5fv20BuxoXfvo91jPqNRg`），
是早先经 cell 侧草稿路径产生的——那条路径变了之后就是死路。

## What Changes

- **agent 文档获得 approve → cast 车道**：去掉 `approve` / `cast` 对 `kind === "agent"`
  的 409（`server/routes/blueprints.js` 四处中的两处），保留 `trial` / `trial-signoff`
  的 409（无舰队可跑回合，如实拒绝）。
- **生命周期 ribbon 覆盖 agent kind**：新增 agent 版投影（草稿 → 批准 → 铸造终止），
  与团队版共用同一份服务端状态机；铸造完成后呈现「已发布 vN / 装进工作台试用」。
- **移除 Studio 里两个 cell 域的发射口**（发射为预设 / 发射为草稿）：它们是
  cell-local 概念（`custom-presets`: 「cell-local by design」；`pack-authoring`:
  「drafts persist in the author's cell」），供给域宿主没有 cell，结构上不存在。
  换成铸造后的「装进我的工作台试用」——供给域把包交给运行域承接，这是
  `supply-studio` 既有「一试在工作域完成」要求的接线，不是新能力。
- **规格按域后实况校正**：`agent-document` 的四个发射口写明各自落在哪个宿主
  （preset / draft 属运行域 cell，cast→publish 属供给域），`supply-studio` 的
  ribbon 要求从「agent approve/cast/trial/signoff 全 409」改为「agent 有
  approve/cast，无 trial/signoff」。

**BREAKING（行为）**：agent 文档的 `approve` / `cast` 从 409 变为可执行；铸造产物
进入市场（`category: "agent"`）。存量草稿不受影响——未批准前仍不可铸。

**Non-goals**：
- 不改管理面信息架构（四个 section 合并、词表统一是后续独立 change）。
- 不改创建入口（「一个主 CTA 收五个门」是后续独立 change）。
- 不在谦面新建 cell-local 的 preset/draft 存储（那会把两个域模型混在一起）。
- 不给 agent 文档补 trial 链（无舰队，试跑无对象）。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `agent-document`: 「Four emit targets」要求补「每个发射口在域拆分后落在哪个宿主」，
  并把「persist 形态」与「铸造产物」的关系写明（铸造不是第二份文档）。
- `supply-studio`: 「生命周期 ribbon 如实镜像服务端状态机」要求从「agent 文档
  approve/cast/trial/signoff 全 409」改为「agent 文档有 approve/cast、无
  trial/signoff」；「一试在工作域完成」要求扩到 agent 铸出物。

## Impact

- **服务端**：`server/routes/blueprints.js`（两处 409 移除）；`server/blueprint-validate.js`
  与 `buildCastManifest` **零改动**（已实证 agent 文档铸造产物为
  `category: "agent"`、过完整发布闸 verdict 为空）。
- **前端**：`web/src/lib/workspace-lifecycle.ts`（新增 agent ribbon 投影）、
  `web/src/pages/AgentStudioPage.tsx`（ribbon 渲染条件、发射口区块替换）、
  `web/src/components/studio/LifecycleRibbon.tsx`（无改，复用）。
- **文案**：`web/src/locales/{en,zh-CN,es,fr,ja}/common.json`（agent ribbon 的终止态
  与「试用」接线；五语 parity 是 `check-locales.js` 硬门）。
- **测试**：`scripts/test-workspace-lifecycle.mjs`（agent 投影）；新增服务端测试钉
  「agent 文档 approve→cast 成功且产物 `category === "agent"`」「trial/signoff 仍 409」；
  `e2e/facet-shell.spec.js` 可加一条铸造闭环（若本机不可跑，交 CI）。
- **风险**：`gateway/pack-sellability-gate.js` 只对带 `fleet` 的清单生效，agent 文档
  天然不触发——所以「收费 agent 包无需试跑报告」是既有行为，本变更不改变它，
  但也不掩盖（写进 design 的风险节）。
