# Proposal

## Why

`check-locales` 的职责是「任何 `t("x.y")` 引用的键在五语里都真存在，否则渲染成裸键」。但它只覆盖 **`web/src` + `facet/web/src`** 两个源树、只校验 **`web/src/locales/*`** 这一个 locale 集。移动端两个面各有**自己的** locale 资源、却**不在门禁内**：

- Expo app：`app/src/i18n/{zh-CN,en}.json`（自有 178 键），`app/src/**` 里 125 处 `t("...")`——`check-locales` 完全不扫 `app/`。
- 小程序：`miniapp/src/**` 也用 `t("...")`（其文案注释写「mirror web/src/locales/zh-CN/common.json」），同样不在扫描范围。

真机/源码取证（2026-12-04）：把 `app/src/**` 里所有 `t("x.y")` 字面量与 `app/src/i18n/zh-CN.json` 比对，**8 个键缺失**：

```
inbox.absent, inbox.done, inbox.empty.inflight, inbox.empty.waiting,
inbox.failed, inbox.laneError, inbox.loadError, inbox.working
```

- `app/src/i18n/{zh-CN,en}.json` **都没有 `inbox` 子树**；`app/src/app/(tabs)/inbox.tsx` 却调用这些 `inbox.*` 键 → 移动端待办页渲染**裸键**（如屏幕上出现 `inbox.absent`）。
- 这些键在 `web/src/locales/zh-CN/common.json` 的 `inbox.*` 里**存在**（含 `inbox.empty.{waiting,inflight}` 与 `laneError`/`loadError`）——即语义在、意图在，只是没带进 app 的独立 bundle；而 **CI 绿**，因为 `check-locales` 根本不看 `app/`。

后果：移动端 i18n 是「门禁外的飞地」——裸键一旦漏进来无人拦（与 web 的真实事故 `common.search`/`facetCurate.loading` 同性质，那些已用 `facet/web/src` 纳入修复）。这是「守卫的域比其名声窄」（`judge-domain-must-not-narrow-beneath-its-name`）：「locale 覆盖检查」名不副实，只查了 web。

## What Changes

把 `check-locales` 的判据域扩到**全部消费同一 i18n 的源树**，且按各树自己的 locale 资源校验：

1. **App（Expo）**：把 `app/src` 纳入扫描；对 `app/src/**` 的 `t("x.y")` 字面量，校验其在 `app/src/i18n/{zh-CN,en}.json`（至少 zh-CN + en）里存在。缺失即判红（并补上这 8 个 `inbox.*` 键）。
2. **小程序**：同理把 `miniapp/src` 纳入；其 reset 文案映射到哪个 locale（若复用 web 资源则对 web locales 校验；若自持则对自身），按其真源校验。
3. **基线棘轮**：两类新源树的既有缺失先入 `locale-coverage-baseline.txt`（带车道+日期），逐步清零；本 change 直属的 `inbox.*` 必须当场补齐（不豁免）。
4. **补齐 8 键**：`app/src/i18n/{zh-CN,en}.json` 增 `inbox` 子树（值可镜像 web 的语义，按移动端语境微调），使移动待办页不再裸键。

## Impact

- 能力：`i18n` 覆盖门（`check-locales`）、`web-i18n`/移动端文案一致性。
- 文件：`scripts/check-locales.js`（扩源树 + 各自 locale 校验）、`scripts/locale-coverage-baseline.txt`（新增 app/miniapp 基线）、`app/src/i18n/{zh-CN,en}.json`（补 inbox 子树）、可能的 `miniapp` 文案源。
- 真源：不改运行时逻辑；只扩门禁 + 补文案。app 与 miniapp 仍是各自 bundle，不动 web 资源。
- 风险：低—中——扩门禁要按各树真源校验，避免用 web 键去比 app bundle 造成假红。要回归：web/facet 既有校验不变；app/miniapp 的真裸键被拦；补齐后 CI 绿；基线带日期。
- 负例自证：在 `app/src` 塞一个 `t("inbox.definitely_missing")` → `check-locales` 判红指名 `app/src/...` 与该键；移除后绿。web 侧既有用例不受影响。
