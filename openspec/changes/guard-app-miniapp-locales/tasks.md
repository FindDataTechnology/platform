# Tasks

## 1. 确认各源树的 locale 真源

- [ ] 1.1 app（Expo）：`app/src/i18n/{zh-CN,en}.json` 为真源（scans `app/src/**`，对这两个文件校验）。确认 app 不再有其它 i18n 资源。
- [ ] 1.2 miniapp：确认 `miniapp/src` 的 `t()` 键解析到哪个 locale（自有 bundle 还是复用 web 资源）。若复用 web `locales/*` 则对 web 校验；若自持则对自身。

## 2. 扩 check-locales 源树 + 按树校验

- [ ] 2.1 `scripts/check-locales.js`：把 `webSrcs` 扩为按源树 + 对应 locale 源的结构（`{scanDir, localeFiles}`）：web/src+facet/web/src→web locales；app/src→app/src/i18n；miniapp/src→miniapp 真源。对每个 `t("x.y")` 用**该树自己的** locale 集判存在（避免用 web 键比 app bundle 假红/假绿）。
- [ ] 2.2 复数后缀逻辑（`_one/_other/...`）同样应用到每棵树。
- [ ] 2.3 报错信息含「树 + 文件 + 缺失键」，与现有一致。

## 3. 补齐 app inbox 子树（本 change 直属，不豁免）

- [ ] 3.1 `app/src/i18n/zh-CN.json` 与 `en.json` 增 `inbox` 子树，覆盖 `app/src/app/(tabs)/inbox.tsx` 用到的：`absent/done/failed/working/laneError/loadError/empty.waiting/empty.inflight`（语义镜像 web，移动端语境微调）。
- [ ] 3.2 再跑比对：app `t()` 键 0 缺失。

## 4. 基线棘轮

- [ ] 4.1 app/miniapp 其余既有缺失（如有）入 `scripts/locale-coverage-baseline.txt`，带车道+日期；逐步清零。
- [ ] 4.2 `check-locales` 对 `inbox.*` 例外走「直属不豁免」（类比现有 `ENFORCED_PREFIXES`），防再次回退。

## 5. 验收与负例

- [ ] 5.1 `node scripts/check-locales.js` 绿（web+facet+app+miniapp 全过，基线不回弹）。
- [ ] 5.2 负例：在 `app/src` 加 `t("inbox.definitely_missing")` → 判红指名 `app/src/...`；移除后绿。
- [ ] 5.3 真机 ego（若能跑 app/小程序）：待办页显示真实文案而非 `inbox.absent`；至少源码比对证明 8 键已补、比对 0 缺失。
- [ ] 5.4 回归：web/facet 既有校验与基线不变；`facet` 事故键仍受覆盖。