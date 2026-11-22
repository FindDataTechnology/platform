# Tasks

## 1. 判据收敛（先做，其余都依赖它）

- [x] 1.1 `packages/core` 新增 `MARKET_ORIGINS` 与 `isMarketOrigin(origin)`，只认 `registry` 与 `facet-catalog`；`bundled` 不算。验证：单测覆盖三态（registry 真 / facet-catalog 真 / bundled 假 / 未知假）。
- [x] 1.2 `registry-bridge.js` 改为从 core 导入判据，`isMarketInstallableEntry` 保留为服务端具名出口（行为不变）。验证：现有服务端安装测试仍绿。

## 2. 修功能缺口：facet-catalog 的工具要能被作者引用

- [x] 2.1 `server/pack-author.js` 的 `/market-servers` 过滤改为「市场来源 ∪ bundled」，用 1.1 的判据显式叠加。验证：facet-catalog 条目出现在返回里、bundled 仍在、registry 仍在。
- [x] 2.2 `PackDraftsView.tsx` 的 `registryMcp` 客户端过滤同步改为同一判据（并改名，去掉 registry 字样）。验证：三来源都在选择器里。

## 3. 修真缺陷：市场条目不索要密钥

- [x] 3.1 `McpServerForm.tsx:68` `isRegistrySetup` → `isMarketSetup`，判据换成 1.1。
- [x] 3.2 `McpServerForm.tsx:123` 初始化 header 输入框的分支用同一判据。
- [x] 3.3 提交时市场条目只发 `{ url }`（已有分支，确认判据换对）。验证：facet-catalog 条目安装时表单不出现密钥输入框，改出「需要连接凭据」的状态与路径。

## 4. 徽标中性化

- [x] 4.1 `McpMarketCard.tsx:38` 与 `SkillMarketCard.tsx:37` 的徽标：判据换成市场来源，文案从硬编码 `Registry` 改为五语的「市场」类中性词（新增 `extensions.market.provenanceBadge`）。
- [x] 4.2 验证：facet-catalog 条目显示徽标，且不显示 `Registry`。

## 5. 反漂移闸

- [x] 5.1 源码级测试：全仓（排除 node_modules/dist/归档）不得出现 `origin === "registry"` / `origin !== "registry"` 字面量；前端不得直接比较 origin。验证：故意写一处应让测试红。
- [x] 5.2 前端与后端对同一组条目结论一致：喂一组含四来源（registry/facet-catalog/bundled/未知）的夹具，两侧判据输出相同。

## 6. 真机验收

- [x] 6.1 截图：工具选择器里能看到 facet-catalog 来源的工具（与 registry 并列）。
- [x] 6.2 截图：点开一个 facet-catalog 来源工具的安装表单，无密钥输入框、有连接凭据引导。
- [x] 6.3 截图：卡片徽标为中性词。

## 7. 出片与上线

- [ ] 7.1 出片（公开仓线），preflight 用字符串字面量验产物（新文案 key、无 `Registry` 徽标残留）。
- [ ] 7.2 滚 tag → 公网验：`platform` 与 `platform-demo` 都要滚（`pack-author` 在服务端）。

## Workflow follow-up

- 归档前 `openspec validate` + `openspec sync`（两份 delta 合入主 spec）。
- 本变更不动：安装/鉴权/凭据解析的服务端行为、目录页、pack 详情页。