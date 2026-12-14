# Tasks

## 1. 物种说明（最小的一步，先做）

- [x] 1.1 补 `catalog.species.data-anchor` 与 `entryPlaza.materials.species.data-anchor` 的五语文案，说明「数据锚 = 可引用的官方数据点（数据源与指标）」。验证：`node scripts/check-locales.js` 通过，且五语都不为 null。
- [x] 1.2 核对六个物种名在 tab / 物种说明 / intro 三处一致（当前 spec 正文写「分身 · 数据锚」而 locale 是「AI 分身 / 官方数据锚」）。验证：逐字比对三处来源。

## 2. 数据锚按 kind 分层

- [x] 2.1 `CatalogView` 的 data-anchor 页签默认只渲染 `kind === "source"`；indicator 折在「另有 N 个指标」后面可展开。验证：生产数据下默认列 22 条，展开后 483 条全在。
- [x] 2.2 端点与机器面不变：`/api/data-anchors-catalog`、`/catalog.json`、`/llms.txt` 仍含全部条目。验证：curl 比对条数。
- [x] 2.3 纯函数测试：分层函数（按 kind 分组 + 总数）在 `scripts/test-catalog-model.mjs` 里加用例；空集、只有 indicator、只有 source 三种形态。

## 3. facade 的关系说明与未上线标注

- [x] 3.1 facade 物种旁加一句话说明它是「已在运行的智能体，部分由市场里的智能体包部署而来」。验证：目录页可见。
- [x] 3.2 undeployed 的 facade 卡片打可读标签「未上线」（中性措辞）。验证：生产 35 条 undeployed 都有标签，11 条 serving 没有。
- [x] 3.3 不隐藏 undeployed，不合并物种。验证：facade 页签仍是 62 条。

## 4. 真机验收（截图，不只数 DOM）

- [x] 4.1 截图：data-anchor 页签默认态（22 个 source）与展开态。
- [x] 4.2 截图：facade 页签的关系说明与「未上线」标签。
- [x] 4.3 截图：六个物种的说明都不为空。

## 5. 出片与上线

- [x] 5.1 出片（公开仓线），preflight 用字符串字面量验产物（新 testid、新文案）。
- [x] 5.2 滚 tag → 公网验：facet 的 facet.yaml 要单独滚（它不在 platform-core 组）。

## Workflow follow-up

- 归档前 `openspec validate` + `openspec sync`；`supply-catalog` 与 `facet-platform` 两份 delta 合入主 spec。
- spec 正文里的物种名（「分身 · 数据锚」）在 sync 时与 locale 对齐为「AI 分身 · 官方数据锚」。
- 已知缺口（不在本变更）：DAAS 导出的 indicator annotation 三处相同，是上游退化。