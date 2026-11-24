# Design

## 现状

```ts
// web/src/i18n/index.ts（今天）
import en from "@/locales/en/common.json";
import zhCN from "@/locales/zh-CN/common.json";
import es from "@/locales/es/common.json";
import fr from "@/locales/fr/common.json";
import ja from "@/locales/ja/common.json";

void i18n.use(initReactI18next).init({ resources: { en…, "zh-CN"…, es…, fr…, ja… }, … });
```

`main.tsx` 注释承诺「initialized before `<App/>` renders」「synchronous, no flash-of-English」。**这两条承诺必须保住**——它们是本次改动的硬约束，不是可以打折的。

## D1 · 活动 locale 静态、其余动态

```ts
// 概念形状（非最终代码）
import en from "@/locales/en/common.json";
const ACTIVE = resolveLocale();
const activeBundle = ACTIVE === "en" ? null : await import(`@/locales/${ACTIVE}/common.json`);

await i18n.init({ resources: { en: { common: en }, [ACTIVE]: { common: activeBundle\.default ?? undefined } }, ... });
```

关键点：

1. **`resolveLocale()` 必须在模块顶层同步可求值**——它是读 `localStorage` + `navigator.languages`，两者都同步。今天就是这样，不需改。
2. Vite 对**模板字面量动态 import 且变量是常量枚举**时会生成独立的 chunk；若它降级为「打包全部」，构建产物检查会立刻发现（见 D3 的判据）。所以 locale 列表要写成 `resolveLocale()` 返回的**字面量联合**，不能让 Vite 把五个都塞进入口。
3. `main.tsx` 的调用点从「import 副作用」改为 `await initI18n()` 后再 `createRoot`。这会把首屏前多一个 await（活动 locale 的 chunk 下载）。**这是有意的**：换来的是 −300 KB，且这个 await 在 `loadAppConfig()` 并行期就可以开始。

## D2 · 切换语言的异步面

```ts
async function changeLocale(l: Locale) {
  if (!i18n.hasResourceBundle(l, "common")) {
     const m = await import(`@/locales/${l}/common.json`);   // 失败 -> throw，不改状态
     i18n.addResourceBundle(l, "common", m.default, true, true);
  }
  await i18n.changeLanguage(l);          // 成功后才写 localStorage
}
```

- **只在成功后写 `localStorage`**。否则一次失败会把用户永久钉在一个语言上（下次启动读到的就是那个坏值）。
- `useLanguage.ts` 现在的切换是同步的；改成 `await`，UI 显示既有 Toast 错误通道。
- 加载期间复用 `RouteFallback`（`App.tsx` 已有 Suspense 骨架），不新造加载态。

## D3 · 「只有活动 locale 进首屏」的判据

不能靠肉眼看 bundle 名字。判据必须可机器执行：

```
构建 -> 读 web/dist/assets/index-*.js
断言：包含活动 locale 的正文串（取该 locale 首个 >12 字的叶子值做探针）
断言：不包含另外三个语种的正文串
断言：存在独立的 <hash>.js chunk，gzip 后约等于其余语种的体量
```

这正是我在调研阶段用的方法（拿 zh-CN 的「展示这个视图时发生了错误…」去 grep 入口 chunk，命中）。落成 `scripts/check-i18n-split.mjs`，进 unit 套件。

## 风险

| 风险 | 处置 |
|---|---|
| Vite 把动态 import 全打包进入口（模板变量非字面量） | D3 的判据直接抓这个；红了就改写法（显式的 `switch` / 静态映射到 `() => import(...)` 五个函数），而不是放弃 |
| 首屏多一次 chunk 请求（活动 locale） | 与 `loadAppConfig()` 并行发起；`en` 保持内联所以回退永不等待网络 |
| 切语言现在可能失败 | 规格已写「失败保持原语言 + 可重试」，不是新增承诺，是把既有隐含行为写实 |
| 单测里 `i18n` 处于未初始化态 | 现有脚本测试用的是 node 侧 JSON，不经 i18n 运行时（`check:locales` 读磁盘）；受影响的只有 e2e，按 task 4 逐条跑 |
