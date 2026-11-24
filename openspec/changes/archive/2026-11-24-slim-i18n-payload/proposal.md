# Proposal

## Why

首屏 JS 里 **59% 是四种用不上的语言**。

```
入口 chunk  index-DVTekT_Y.js    1808 KB raw / 590 KB gzip
  其中五份 locale 全量静态 import   346 KB gzip   <- 实测：gzip 后 346KB
  其余（React/router/store/外壳）   244 KB gzip
```

来源：`web/src/i18n/index.ts:9-13` 把 `en` / `zh-CN` / `es` / `fr` / `ja` 五份 `common.json` 全部静态 `import`，每份 4,223 键、115–210 KB minified。我在生产构建产物里搜到了 zh-CN 的正文串，确认它们真的进了入口 chunk，不是被 tree-shake 掉的死代码。

**为什么现在做**：页面级代码分割这一层已经做完了（75 个懒 chunk，echarts/shiki/mammoth 都不在入口），入口只剩两个大头：React 全家桶（不可再压）与 locale（可压 4/5）。冷开时浏览器要下 590 KB gzip 才能画出第一帧，对一个「打开就为了问一句话」的产品，这是最钝的那一刀。

**为什么是「那四种」**：绝大多数请求只需要一种语言。把 4 份用不上的包留在首屏，等于让每个中文用户替英/西/法/日四个语种付费。

## What Changes

- `web/src/i18n/index.ts` 改为**只静态 import 当前活动 locale**，其余四份用动态 `import()` 在切语言时按需加载。
- 首屏渲染语义保持不变：`main.tsx` 的注释承诺「initialized before `<App/>` renders」，这条**必须继续成立**——活动 locale 的那一份仍在渲染前同步就绪，不引入语言闪烁（FOUC）。
- 切语言时若目标语言尚未加载，加载期间复用既有 `RouteFallback` / `Suspense` 骨架，加载完成后 `i18n.addResourceBundle` 并 `changeLanguage`；失败时**保持当前语言并给出可重试的错误**，不允许静默切到空白。
- `en`（`fallbackLng`）**永远随首屏加载**——缺键回退不能依赖一次网络往返。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `internationalization`：现有 requirement 只说「initialize with resource bundles for the supported locales」，没有规定**何时**加载。本次要把「首屏只加载活动 locale + `en`，其余按需加载」写成可验收的行为，并写清切语言期间的过渡与失败语义。

## Impact

- `paas/web/src/i18n/index.ts`（`en` 静态 + 其余四个静态-specifier thunk；`initI18n()` 返回 Promise）
- `paas/web/src/i18n/useLanguage.ts`（`changeLocale` 变 async）
- `paas/web/src/main.tsx`（`Promise.all([initI18n(), loadAppConfig()])` 之后才挂载）
- `paas/web/src/components/settings/GeneralSection.tsx` / `pages/LoginPage.tsx`（接住 Promise）
- `paas/web/src/locales/*/common.json`（新键 `common.languageLoadFailed`，五语种）
- `paas/.github/workflows/ci.yml`（gates job 在 `Build web (e2e seam)` 之后跑分割闸）
- 预期收益：首屏 gzip **590 KB → ~290 KB**（−4 份 locale）
- **验收位置**：判据读构建产物，而本机（8 GB）跑 `vite build` 会把 swap 打满、整机卡死。因此**闸在 CI 的 gates job 里跑，本地只跑源码级检查**（`check:locales` / `biome` / `tsc`）。红证已在改前的产物上取到（590 KB gzip / 5 语种全在），绿证由 CI 产出。

## 非目标

- 不改 locale 的键结构、不拆命名空间（`common` 单一 NS 保持不变）
- 不做 SSR / 首屏内联关键文案
- 不动 `site-plaza` / `site-zhiyu` 的独立站点（它们各有自己的 i18n 机制）
- 不优化 React 全家桶那 244 KB
