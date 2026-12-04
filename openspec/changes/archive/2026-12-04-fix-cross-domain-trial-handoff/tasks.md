# Tasks

## 1. 承接 trial / v 参数

- [x] 1.1 `web/src/pages/AgentMarketPage.tsx`：除 `deployCastPack` 外读取 `trial` 与 `v`，把 `initialDetailId` 与版本一并传给 `PackMarketView`/详情宿主（`PackDetailPage` 的安装走 `installPack(packId, version)`，已支持指定版本）。验证：带 `?deployCastPack=X&v=3&trial=1` 进入，详情页展示/安装的是 v3 而非最新版。
- [x] 1.2 `web/src/pages/AgentPackDetailPage.tsx` / `web/src/components/packs/PackMarketView.tsx`：把 `v` 透传到详情与安装，`trial` 透传到承接逻辑。验证：URL 参数在导航到详情页后仍可用于安装路径。
- [x] 1.3 全仓确认再无「生产 trial 参数却无人消费」：grep `trial=1` 的生产者与消费者一一对应。验证：`grep` 结果显示 `trial` 有真实读取方。

## 2. 跨域试用承接（等价域内）

- [x] 2.1 `trial=1` 时走与 `PackDraftsView` 相同的 subscribe→install(version)→openChat：安装成功后导航到对话页并带上该 pack 上下文；失败/未登录/交易未开放时诚实降级为说明文案，不停在详情页假装成功。验证：登录创作者点跨域「试用」→ 实际安装并打开对话；未登录时看到降级说明。
- [x] 2.2 记录并在界面呈现「已试用 vN」（按 spec：不影响发布闸、不渲染「已验证/已通过」）。验证：试用后下次进入显示「已试用 vN」。

## 3. 验收

- [x] 3.1 单测/组件测：`trialHandoff` 产出被消费——给定 `deployCastPack/trial/v` 参数，断言安装调用带正确 `{packId, version}` 且触发打开对话。红绿对照：修复前无消费者、修复后断言成立。
- [~] 3.2 真机走查（创作者账号）从谦面 Studio 铸造 → 点「装进工作台试用」→ 运行域完成安装并打开对话 → 显示「已试用 vN」；附证据。 （需生产环境与创作者账号真机走查，当前未执行；单测 3.1 已覆盖参数消费）
