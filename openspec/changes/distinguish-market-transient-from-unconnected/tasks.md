# Tasks

## 1. 配置状态三元化

- [ ] 1.1 `web/src/lib/app-config-store.ts`：`AppConfig` 里把 `packMarketplace: boolean` 语义扩为「已知 true / 已知 false / 未知」，最简实现：新增 `configLoaded: boolean`（默认 `false`），`loadAppConfig` 成功 `emit` 时置 `true`，超时/异常分支保持 `false`。`getAppConfig`/`useAppConfig` 透出该字段。
- [ ] 1.2 `loadAppConfig` 失败分支：保留默认值但**不要**把 `packMarketplace` 固定在 false 当作结论——消费面据 `configLoaded` 区分「还没读到」与「读到 false」。

## 2. 市场面未知态

- [ ] 2.1 `web/src/pages/AgentMarketPage.tsx:177`：条件从 `packMarketplace === false` 改为「`configLoaded && packMarketplace === false`」才渲染 `unavailableTitle/Body`；`!configLoaded` 时渲染「正在读取市场配置…」，并在超时后转「没能读到市场配置」+ 重试按钮。
- [ ] 2.2 重试按钮调 `loadAppConfig(0)`（无超时）后刷新 store；成功后市场面按真实值渲染（`AgentMarketPage.tsx:192` 的 `packMarketplace !== false` 分支已就绪）。

## 3. 失败后自愈重取

- [ ] 3.1 `main.tsx` 启动的 `loadAppConfig()` 首次失败时，安排一次延迟重取（如 2s、最多 3 次指数退避），成功即 `emit`；不阻塞首帧（首帧仍用默认渲染，只是市场面显示「读取中」）。
- [ ] 3.2 或在 `AgentMarketPage` 的 `!configLoaded` 态挂一次 `useEffect` 触发重取（择一，避免两处重复重取打架）。优先集中在 store 层做，消费面只读状态。

## 4. 文案

- [ ] 4.1 新增 locale 键（`market.config.loading` / `market.config.retry` / `market.config.unreadable`）全 5 语种；`unavailableTitle/Body` 保留给「确认未接市场」。
- [ ] 4.2 自证：任何 `socket hang up` / `502` / `fetch` 类实现细节不出现在用户可见结论里（仅可作重试态的小字原因，且需人话包装）。

## 5. 验收

- [ ] 5.1 单测/组件测：把 store 置为 `configLoaded:false` → `AgentMarketPage` 渲染重试态、不渲染 `unavailableTitle`；置 `configLoaded:true, packMarketplace:false` → 渲染 `unavailableTitle`；置 `true` → 渲染市场。
- [ ] 5.2 真机 ego：devtools 把 `/api/config` 限速到 >1.5s（或临时在服务端加延迟）→ 首屏市场面见「读取中/重试」，**不**见「本部署未启用智能体市场」；放开限速后点重试或等待 → 市场出现。前后截图 + `/api/config` 原始返回作为证据。
- [ ] 5.3 负例：真实 `packMarketplace:false` 的部署（或构造 `/api/config` 返回 false）仍显示「本部署未接市场」。