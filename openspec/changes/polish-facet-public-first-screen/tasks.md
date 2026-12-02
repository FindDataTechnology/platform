# Tasks

## 1. 取证与守门基线

- [ ] 1.1 把 2026-12-02 三张基线截图与读数记入 change 的 `evidence/`（EN 精选 1/3 中文、390px 首卡在首屏外、intro hero CTA 指向创作台）；验收：三个文件存在且读数可复核。
- [ ] 1.2 新增三个红断言：精选 EN 零中文主轨、390px 首卡在视口内、intro hero 主 CTA 落浏览路由；验收：每条断言在改动前跑出红，改动后跑绿。

## 2. 介绍页主行动改为浏览

- [ ] 2.1 `IntroView` hero 主 CTA 改指向「从这里开始」第一步的浏览路由，创作台降为次级入口；五语新增浏览 CTA 键；验收：`check-locales` 五语 parity 绿，`test-facet-shell-labels` 绿，intro 静态契约不变。
- [ ] 2.2 真机匿名打开 intro 点主 CTA，落在浏览面且无登录门；验收：截图 + URL 记录，次级创作入口仍可见。

## 3. 精选条目的五语展示字段

- [ ] 3.1 市场读面投影 `featured` 时按五语 name/description 覆盖度裁定有效值，缺项不进精选但保留普通列表与既有回落；验收：单文件测试三例（齐全/缺项/补齐）绿，非精选条目字节不变。
- [ ] 3.2 补齐当前缺 en 覆盖的精选条目展示字段（不改 packId/版本/内容）；验收：`locale=en` 下精选卡零中文主轨，缺项计数 0。

## 4. 窄屏筛选折叠

- [ ] 4.1 `PackMarketView` 在 ≤390px 把线/领域/未归类 chip 收进摘要控件，折叠状态写入 URL 并与 `writeFilters()` 共用写通道；宽屏与取数参数不变；验收：单测覆盖折叠/展开/筛选往返与旧链接缺省态，390px 五语 `scrollWidth == clientWidth`。
- [ ] 4.2 真机 390px 验证首卡在首屏内、选线后刷新筛选与折叠态都保持；验收：截图 + URL 记录，壹座 Store 面同条件对照一张。

## 5. 门禁、出片与现网验收

- [ ] 5.1 `check-locales` / `test-facet-shell-labels` / `design-lint` / web typecheck+build 全绿，基线不放宽；验收：四条命令输出绿。
- [ ] 5.2 出片并把 facet 站与壹座 Store 面滚到同片；验收：资产 hash 变化 + 两址核心路径 200。
- [ ] 5.3 现网 ego-browser 走三镜头：EN 精选零中文、390px 首卡在首屏、intro 主 CTA 落浏览；验收：三张截图 + 读数落 `evidence/`，in-pod 资产标记在位。

## Workflow follow-up

- 验收通过后 `openspec sync` → `openspec archive` 本 change。
- 若覆盖度补齐涉及市场内容真源仓，按该仓自己的写入口提交后再出片，不在本 change 内改运行时契约。
