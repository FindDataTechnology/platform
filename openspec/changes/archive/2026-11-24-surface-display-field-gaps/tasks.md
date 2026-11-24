# Tasks

## 1. 服务端对账

- [x] 1.1 `gateway/packs.js` 新增 `displayFieldGaps()`：与 `coverageBoard` 同一条 SELECT（latest version per pack），逐包返回 `{id, name, present[], missing[]}`，六个字段取自 `pack-display-format` 的闭集（`identity`/`promise`/`audience`/`outcomes`/`examples`/`domain`）。判据是 `manifest[f] === undefined`（见 design D1）。验证：新增 `scripts/test-display-field-gaps.mjs`——夹具含一个全声明包（`missing` 为空）与一个只有 `description` 的包（`missing` 含全部六项）；断言不读 fallback、不读 locale 覆盖。

- [x] 1.2 路由 `GET /api/packs/curation/display-gaps`，与 `/api/packs/curation/coverage` 同样的 admin 门（复用同一处中间件，不新开鉴权路径）。验证：`scripts/test-display-field-gaps.mjs` 里断言非 admin 请求 403/401、admin 请求 200 且形状与 1.1 一致。

- [x] 1.3 与 en 覆盖分母分离的钉子：一个「声明了 promise 但未翻译成 en」的夹具，缺口视图不报 gap 而 `coverageBoard` 报 gap。验证：同文件一条断言，两个函数的输出在该夹具上分别正确（spec 第三条 scenario）。

## 2. 前端缺口视图

- [x] 2.1 `facet/web/src/CurateView.tsx` 新增「显示字段缺失」区块：顶部按字段可点的过滤（六个 chip + 「全部」），表格一行一个包、列是六字段的有/无、按缺失数降序。验证：`e2e/facet-shell.spec.js` 加一条——打开 `#/curate`，缺字段的包出现在表里，点 `promise` chip 后列表收窄且计数正确。

- [x] 2.2 每行链到该包的编辑面（`#/studio?pack=<id>` 或既有的创作面入口，按当前创作台的真实地址）。不预填任何显示字段文本。验证：e2e 断言点击行后 URL 正确，且进入编辑面后显示字段为空（不是被代填的）。

- [x] 2.3 视图首句说明分母：「这是作者没写的可选字段，与发布日期/译文覆盖无关」。验证：`node scripts/check-locales.js` 五语齐全；`scripts/test-facet-shell-labels.mjs` 不因新键失败。

## 3. 文案与命名纪律

- [x] 3.1 五个 locale 补：`facetCurate.gaps.title`、`facetCurate.gaps.lead`、六个字段名（复用 `catalog` 或 `packs.specSheet` 已有的字段词，不新造）。验证：`check-locales` 绿；新增断言——缺口视图的字段词与详情页/发布面板使用的是同一组键（不出现「承诺」与「一句话承诺」并存）。

- [x] 3.2 两个视图的标题不同词：覆盖度看板 = 译文覆盖率，缺口视图 = 显示字段缺失。五语各自成立。验证：加一条断言（同 `test-facet-board-naming.mjs` 的形态）——两组标题在任何一语中不相等。

## 4. 端到端验收

- [ ] 4.1 用真实数据验收：线上 `GET /api/packs/curation/display-gaps` 返回 142 个包，统计 `promise` 缺失数应为 142（与先前实测 0/100 采纳一致，数字不必相等但量级一致）；`#/curate` 页面渲染该视图且可过滤。验证：`curl` 输出与截图，附 PR。

- [x] 4.2 跑闸：`npm run typecheck`、`node scripts/design-lint.mjs`、`node scripts/check-locales.js`、`node --test scripts/test-display-field-gaps.mjs`、`e2e/facet-shell.spec.js`。验证：全部退出码 0。

---

归档豁免：2026-11-25 4.1 用真实数据验收：线上 `GET /api/packs/curation/display-gaps` 需登录态（`curl` 匿名得 `Authentication required`），142 包的统计与 `#/curate` 页面渲染需真浏览器走查；代码与单测已绿（4.2 全闸退出 0）。
