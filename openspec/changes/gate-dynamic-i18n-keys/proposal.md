# Proposal

## Why

`check-locales` 的职责是「任何 `t("x.y")` 引用的键在 locale 里真存在，否则渲染成裸键」——它号称是 i18n 覆盖门。但它的匹配式只认**静态字面量键**：

```js
const LITERAL_T_RE = /\bt\(\s*["'`]([A-Za-z0-9_$][A-Za-z0-9_$.\-]*)["'`]/g;
```

要求 `t(` 后紧跟引号、且键串**以引号闭合**。于是两类**动态键完全不被检查**（`gitee/main` 实测正则行为）：

- **插值模板** `` t(`facetShell.${ns}.${view}`) ``、`` t(`catalog.species.${s.species}`, s.species) `` → 正则 **0 捕获**（静态段后是 `${`，不闭合）。既不算真键、也不报缺——**整段隐形**。
- **变量键** `t(s.i18nKey)`、`t(key)` → `t(` 后不是引号，**完全不匹配**。

规模（`gitee/main`）：`t(\`…${…}\`)` 插值调用 **331 处、106 个文件**（`facet/web/src` 尤多：`facetShell.*`、`catalog.species.*`、`catalog.benchDetail.reason.*`、DocsView 22 处…）。即**占比最大的动态键形态，门禁完全看不见**——一个 `t(\`x.${k}\`)` 展开到不存在的 `x.foo` 就渲染裸键，而 `check-locales` 绿。

部分动态调用带 `defaultValue` 兜底（`t(\`a.${k}\`, fallback)`，缺键退回 fallback，安全）；但大量**不带兜底**（如 `` t(`facetShell.entries.${id}`) ``、`` t(`facetShell.${ns}.${view}`) ``），这些一旦展开缺键就是裸键。今天抽样的键族（`facetShell.entries.*`、`catalog.species.*`）是完整的，所以**当前没红**；但门禁不保证，新增一个枚举值/命名空间就静默裸键。这是「守卫的判据域比其名声窄」（`judge-domain-must-not-narrow-beneath-its-name`）：门叫「locale 覆盖」，只覆盖静态键、漏掉最主流的动态键。

## What Changes

让 i18n 覆盖门至少对动态键做到**可判其安全或不安全**：

1. **识别动态键**：把 `t(\`prefix.${…}\`)`（插值模板）与 `t(expr)`（变量键）识别出来，与静态键分开统计。
2. **对动态键分三档**：
   - **有 `defaultValue` 兜底** → 视为安全（缺键退回默认），记账放行（可选：仍校验 `defaultValue` 本身非裸键）。
   - **插值但前缀族存在**（如 `facetShell.entries.` 是存在的前缀，`${id}` 是受控枚举）→ 允许，但要能**证明枚举封闭**：在 `defaultValue` 缺失时，要求该插值点在源码里由**封闭枚举**驱动（`Object.keys(locales.facetShell.entries)` 或显式常量集），否则判「动态键无兜底且枚举不封闭」。
   - **变量键无兜底** → 判红（无法静态保证）。
3. **基线棘轮**：把现存 331 处按「有兜底/族完整」入基线（带车道+日期），真正无兜底且不可证的少数清掉；新代码引入无兜底动态键即红。
4. **不误伤**：`t(\`…\`, fallback)` 一律放行；`t(s.i18nKey)` 那种键本身来自服务端/核心枚举的，允许以显式 allow 注释豁免（`// i18n-dynamic-ok: keys from core NAV_SURFACES`）。

## Impact

- 能力：i18n 覆盖门（`check-locales`）、`facet/web/src` 与 `web/src` 的动态键卫生。
- 文件：`scripts/check-locales.js`（+ 动态键识别与分档）、`scripts/locale-coverage-baseline.txt`（动态键基线）、可能的少量源码补 `defaultValue` 或 allow 注释。
- 真源：不改运行时 i18n；只扩门禁判据 + 补齐个别无兜底动态键。
- 风险：中——正则要正确区分「有 defaultValue 的第二参」与「插值模板」，避免误红 331 处。要回归：现有静态键校验不变；带兜底动态键不被误伤；真·无兜底变量键被抓。
- 负例自证：新增 `` t(`x.${k}`) ``（无兜底、`x.` 族不存在）→ 判红；`t(\`x.${k}\`, "fallback")` → 放行；`t(s.i18nKey)` 有 allow 注释 → 放行；静态缺键仍红。
