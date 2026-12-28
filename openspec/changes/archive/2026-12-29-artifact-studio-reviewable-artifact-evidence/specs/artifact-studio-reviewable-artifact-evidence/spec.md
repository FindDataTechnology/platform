# artifact-studio-reviewable-artifact-evidence Specification

## Purpose

锁定 artifact-studio 蓝图故事 `us-as-reviewable-artifact`（产物可评审，时间戳可核）的证据口径：评审读面每块看板面板必须带其取数时间，刷新后仍为旧数据的面板必须标「陈旧」并保留真实旧取数时间（A1）；面板快照没有取数时间时必须明示「时间未知」、不得留空或冒充新鲜（A2）。证据以 `lib/artifact-ledger.js` 的 `artifact-panel-freshness/1`、`facet/artifact-routes.js` 的 `/api/artifacts*` 读面和 `facet/web/public/artifacts.html` 的面板卡渲染接线为准，由 `scripts/test-artifact-studio-stories.mjs` 直接调用真实实现复跑验证（场景 A1 / A2）。

## ADDED Requirements

### Requirement: 评审读面每块看板面板带其取数时间，刷新后仍为旧数据的面板标陈旧

`lib/artifact-ledger.js` 的 `annotateArtifactPanels` / `buildPanelFreshness` 与 `facet/artifact-routes.js` 的产物登记、详情、列表、评审、发布读面 SHALL 为每块看板面板附带其真实取数时间（`fetchedAtIso` / `timeLabel`）与新鲜度状态；刷新后取数时间未前进或早于刷新边界的面板 MUST 标为 `stale` 并带「陈旧」徽章，且保留其真实旧取数时间而不是改写为刷新时间；`facet/web/public/artifacts.html` 的面板卡 MUST 渲染「取数时间」与陈旧徽章。

#### Scenario: 含看板面板的产物评审读面带取数时间，刷新后旧数据面板标陈旧（A1）

- **WHEN** 运行 `node scripts/test-artifact-studio-stories.mjs --story us-as-reviewable-artifact --scenario A1`
- **THEN** 退出 0 并输出 `pass us-as-reviewable-artifact.A1: …`；含看板面板的产物在登记、详情、评审响应与发布快照读面每块面板都带取数时间 `t1`
- **AND** 发布后刷新草稿（revenue 取数时间前进到 `t2`、orders 仍为 `t1` 且无 kept 标记）后 `revenue` 新鲜 `t2`，`orders` 状态 `stale`、带「陈旧」徽章且保留真实旧取数时间 `t1`；详情/列表/纯账本对比与 `refreshedAt` 刷新边界结论一致；`/artifacts` 页面按 `panelFreshness` 渲染取数时间与陈旧徽章

### Requirement: 面板快照无取数时间时明示「时间未知」，不空白冒充新鲜

面板快照缺失、非法或空白的取数时间 MUST 被判为 `state=unknown`、`fresh=false` 并明示「时间未知」（`timeLabel` / `fetchedAtLabel` / `badges` 非空），不得编造取数时间或留空冒充新鲜；`facet/web/public/artifacts.html` 的面板卡 MUST 渲染「时间未知」徽章并以「时间未知」回落取数时间文案。

#### Scenario: 某面板快照无取数时间时展示明示「时间未知」（A2）

- **WHEN** 运行 `node scripts/test-artifact-studio-stories.mjs --story us-as-reviewable-artifact --scenario A2`
- **THEN** 退出 0 并输出 `pass us-as-reviewable-artifact.A2: …`；缺失/非法/空白取数时间面板及 spec-only 面板均为 `state=unknown`、`fresh=false`、`timeUnknown=true`，`fetchedAt`/`fetchedAtIso` 为 `null`，`timeLabel`/`fetchedAtLabel` 与 `badges` 明示「时间未知」
- **AND** 详情/列表/纯账本读面一致；`/artifacts` 页面保留「时间未知」徽章与取数时间回落文案

### Requirement: 故事场景判据以真实实现的可复跑探针为证据并双侧登记

`scripts/test-artifact-studio-stories.mjs` SHALL 直接加载并调用本仓真实实现（`facet/artifact-routes.js` 的 `/api/artifacts*` 路由处理器与 `lib/artifact-ledger.js` 面板新鲜度核心）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `us-as-reviewable-artifact.A1` / `.A2`，并与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs artifact-studio-reviewable-artifact-evidence` 与两条探针命令
- **THEN** 声明校验输出 `artifact-studio-reviewable-artifact-evidence: 2 scenario declaration(s) valid`，两条探针分别输出 `pass us-as-reviewable-artifact.A1` / `pass us-as-reviewable-artifact.A2` 并退出 0