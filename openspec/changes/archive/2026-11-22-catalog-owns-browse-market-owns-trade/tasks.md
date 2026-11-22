# Tasks

## 1. 目录页接管只读详情

- [x] 1.1 `CatalogItem` 增 `detail`；pack 项 `detail: true` 且 `href: null`；其余五物种 `detail: false`。测试 23/23（含 `only pack declares an in-place detail`）。
- [x] 1.2 `CatalogView` 接 `PackDetailDialog`（`installSurface={false}`、`onOpenChange` 关闭清空）；**生产验收待 3.1**（本地无 pack 源）。
- [x] 1.3 **真机抓到缺陷并修复**：`installSurface={false}` 只挡探测请求、没挡 UI，弹窗仍渲染「克隆到我的工作室/订阅并安装/一键装成团队」。给共享组件加 `readOnly` 开关（缺省 false，壹座与市场零变化），目录页传 `readOnly`。修复后实测弹窗内只剩「✕」与「版本历史▸」，`fork:false subscribe:false`，`writes: []`。
- [x] 1.4 交易出口：只读弹窗保留「清单 JSON」与版本历史（读），用户要交易走导航「智能体市场」。**注**：我原计划在弹窗内放一个「去市场」链接，但 `readOnly` 已隐藏整排行；改为依赖常驻导航——这是更小的改动，且不引入组件新分支。

## 2. 命名收敛

- [x] 2.1 五语 `catalog.species.pack` → 功能集 / Packs / Packs / Packs / 機能セット；parity 绿。
- [x] 2.2 `#/packs` 的导航名仍是「智能体市场」，未误改；目录页页签是「功能集」——两者不同名。

## 3. 真机验收（截图，不只数 DOM）

- [x] 3.1 生产实测：功能集页签 60 卡 → 点开弹窗内容 5,085 字符（名称/作者/v19/角色全文）→ 关闭回列表。截图三态已看。
- [x] 3.2 请求取证：打开目录页到关闭弹窗，全部 **GET**（`/api/extensions/market`、`/api/packs/{id}`），`writes: []`。
- [x] 3.3 `#/packs` 回归：`PackMarketView` 的调用点 `installSurface:!1` 且**不带 `readOnly`**（产物实测），故订阅/安装按钮在市场中照常渲染。

## 4. 出片与上线

- [x] 4.1 出片两轮：`sha-a226e0f`（初版）→ `sha-89364be`（readOnly 修复）；快照 3824 文件禁品门与 gitleaks 均绿。
- [x] 4.2 滚 tag → 公网验：页签「功能集 141」、导航「智能体市场」、详情就地打开、写按钮消失、零写请求。

## Workflow follow-up

- 归档前 `openspec validate` + `openspec sync`。
- 本变更不触碰导出链、机器面、兼容门。
