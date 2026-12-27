---
stories:
  - us-tide-verify-evidence-bundle
---

# Change: tide-verify-evidence-bundle-evidence

## Why

`product-blueprints/tide.yaml` 的 `us-tide-verify-evidence-bundle`（验证证据以可校验、可脱敏的客户证据包交付并在看板可见）已是 ready，但 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap（no-carrier），场景证据链无法闭合。

验证证据包本体已经落地并由单测覆盖：

- `lib/verify-evidence-bundle.js`：verify-evidence-bundle/1 结构校验、sha256 完整性、changeId/commit 候选链、UI 改动客户可见截图要求、客户安全投影（只取 `customerView.scenarioIds` 与 `visibility="customer"` artifact，扫邮箱/令牌）；
- `scripts/tide-regate.mjs`：verify 卡（`kind=verify` 或 taskId 以 `--review-verify` 结尾）的 gate 追加 `verify-evidence-bundle` 项，缺包/结构非法/篡改/changeId 不符/commit 失配/customerView 不安全/UI 改动无客户截图或视频时 verdict=block 且 missing 含 `verify-evidence-bundle`，四个必选检查 id 不变；
- `facet/tide-overview-routes.js` + `facet/web/src/HumanBoardView.tsx`：`GET /api/tide/evidence-bundles` 只返回客户可见且脱敏通过的 bundle，`GET /api/tide/evidence-bundle` 返回客户视图，看板 `#/tide?view=evidence` 深链/刷新可重现；
- `docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/bundle.json`：首份样板包（verdict=pass，customerView 仅 `ui-flow` 场景与 4 张 390×844 customer 截图）。

本 change 只补故事证据载体与可复跑的三条场景判据，不改已经生效的实现行为，不改故事正文与 ready 状态（不把故事标成 verified）：

- `scripts/test-tide-stories.mjs`：新增 `us-tide-verify-evidence-bundle.A1/A2/A3` 三条真实锚探针（临时 SQLite 台账真跑 `tide-regate.mjs --dry-run --json`；真实 express 路由 + 样板包 HTTP 面；CLI validate + 真实 PNG 头尺寸 + `node --test` 全绿）；
- `acceptance.yaml`：3 条 dotted 场景声明（`us-tide-verify-evidence-bundle.A1/A2/A3`）；
- `product-blueprints/tide.yaml`：故事登记 `links.changes: [tide-verify-evidence-bundle-evidence]`，追加蓝图 history v59，status 保持 ready。

## What Changes

1. `scripts/test-tide-stories.mjs`：新增 A1/A2/A3 场景判据（真实 CLI/HTTP/文件头断言，不做静态文案锚）。
2. `acceptance.yaml`：3 条 dotted 场景声明，绑定 `node scripts/test-tide-stories.mjs --story us-tide-verify-evidence-bundle --scenario A1|A2|A3`。
3. `specs/tide-verify-evidence-bundle-evidence/spec.md` 与 `tasks.md`：判据口径与验证清单。
4. `product-blueprints/tide.yaml`：`us-tide-verify-evidence-bundle.links.changes` 登记本 change，版本 58→59，追加 history，status 保持 ready。

## Stories

- `us-tide-verify-evidence-bundle` — 每次 verify 产出带 sha256 校验、场景真实/模拟标注与客户安全投影的 verify-evidence-bundle，并在 Tide 看板「客户证据」页直接查看。

## 判据口径

- A1：在临时 SQLite 台账建 verify 卡、`--review-verify` 结尾的 review 卡与 implement 卡，真跑 `node scripts/tide-regate.mjs <taskId> --db <tmp> --dry-run --json`：前两者 gate.checks 恰好追加 1 项 `verify-evidence-bundle`（缺包 fail）、verdict=block 且 missing 含该项，`file-whitelist`/`ci`/`acceptance`/`openspec` 四个必选检查 id 仍在；implement 卡不得追加。
- A2：真实 express `registerTideOverviewRoutes` + 临时 evidence root（样板包可见 + 一份 `customerView.visible=false` 的隐藏副本）：`GET /api/tide/evidence-bundles` 只返回客户可见包（count=1、skipped=1、不泄露 hidden 路径/标识、卡片无 changeId/commit），客户计数 scenarioCount=1/artifactCount=4；`GET /api/tide/evidence-bundle` 客户视图仅 `ui-flow` 场景、带预期/实测与 4 张经 `/api/tide/evidence` 的截图，逐张 HTTP 200 + image/png + PNG IHDR 390×844；`App.tsx` 深链 `#/tide?view=evidence` 与 `HumanBoardView.tsx` 客户视图渲染锚在。
- A3：`node scripts/verify-evidence-bundle.mjs validate docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/bundle.json` 输出 `OK verify-evidence-bundle/1 … verdict=pass`；`buildCustomerView` 仅含 `ui-flow` 场景与 4 张 customer 截图（真实文件头 390×844）；`node --test lib/verify-evidence-bundle.test.mjs facet/verify-evidence-bundle-route.test.mjs` 24 tests 全绿（TAP `# fail 0`）。

## 非目标

- 不改 `lib/verify-evidence-bundle.js`、`facet/tide-overview-routes.js`、`facet/web/src/HumanBoardView.tsx` 等已生效实现。
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。
- 独立 Facet 实例看板四张 390×844 截图的真实浏览器实测记录在 `docs/verify-evidence-bundle.md`，本仓 CI 探针以 PNG 头尺寸 + 路由/源码锚复判，不伪造浏览器运行。