# BDD 验收覆盖：声明审计、门禁与看板

> schema：`story-acceptance-audit/1`
> 代码：`lib/story-acceptance-audit.js`（纯规则）、`scripts/lib/story-acceptance-repo.js`（磁盘装配）、`scripts/tide-audit-acceptance.mjs`（CLI）、`lib/story-verdict.js`、`scripts/tide-blueprint.mjs`、`facet/tide-human-board.js`、`facet/web/public/observability.html`
> 关联 change：`facet-bdd-acceptance-gate`（归档后合并进 `openspec/specs/story-evidence-binding/spec.md`）

## 1. 为什么补这一层

BDD 要成为软件自迭代 loop 的验收层，必须同时闭合两件事：

1. **声明覆盖（本层）**：每个蓝图故事的全部 Given/When/Then 场景，都能在关联 change 的 `acceptance.yaml` 里找到证据生产者声明；
2. **执行证据（既有 `storyVerdict` 层）**：这些声明在真实 gate 执行后产出带 `criteriaHash` 或时间有效性的证据，故事才能从 `ready` 升到 `verified`。

过去只有第 2 层：`boardDocument` 的 `scenarioCoverage` 从未收到 `declarations`；`check-product-blueprint changes` 只校验已有 `acceptance.yaml` 的引用是否合法，open change 缺声明或只声明部分场景仍然全绿；归档缺少 `acceptance.yaml`（例如 O11）也无从发现。结果是一条故事可能挂了 change 却没有任何场景生产契约，看起来「做了」，实际永远无法 `verified`。

因此本层把「缺声明」从隐性债务变成：**可审计的覆盖率数字 + open/归档边界门禁 + 看板缺口清单**，但与执行证据覆盖率严格分开显示，不把声明当成已执行。

## 2. 口径

- **故事场景全集**：蓝图 `user_stories[].acceptance[]`；场景 id 为显式 `id`，未写时按顺序回退 `A1..An`（`storyScenarioIds`）。
- **已声明**：所有 change（open + archived）的 `acceptance.yaml` 中 `(story, scenario)` 去重集合；证据 id 仍为既有 `<story>.<scenario>`。
- **完整覆盖故事**：故事总场景数 > 0 且缺失场景 = 0。
- **门禁错误**：open change 的 `proposal.md` 声明故事后，若缺少 `acceptance.yaml` 或漏任一场景，逐条报 `SCENARIO_NOT_DECLARED`（error）。`story: none`、未声明故事、声明文件本身无效（由既有校验负责）不重复触发。
- **归档历史**：不追溯判红（grandfather）；只计入审计债务 `archivedWithStoriesMissingDeclarations` 和缺失故事清单。
- **缺失 ≠ 0**：`summarizeBoardAcceptance` 在没有任何 `scenarioCoverage` 时返回 `available: false`；看板遇到 `available=false` 显式提示，不渲染 0%。

## 3. 审计 CLI

```sh
# 全仓摘要 + 缺声明最多的蓝图/故事
node scripts/tide-audit-acceptance.mjs [--limit 20]

# 单蓝图缺口清单（人读）
node scripts/tide-audit-acceptance.mjs --blueprint long-term-collaboration --limit 20

# 机器读完整口径（蓝图、故事、缺失场景、change 债务）
node scripts/tide-audit-acceptance.mjs --json > /tmp/bdd-audit.json
```

输出 `story-acceptance-audit/1`：

| 字段 | 含义 |
| --- | --- |
| `summary.blueprints / stories / scenarios` | 蓝图、故事、场景总数（受 `--blueprint` 过滤影响故事侧；change 门禁始终按全蓝图核验） |
| `summary.declared / missing / coverageRatio` | 场景已声明数、缺声明数、覆盖率 |
| `summary.storiesFullyDeclared / storiesWithMissing` | 完整覆盖故事数 / 仍有缺声明故事数 |
| `summary.byDeclaredStatus` | 按故事声明状态（ready/draft/...）分布 |
| `summary.changes` | change 总数、有/无声明、声明无效、open 数、open 缺声明、open 门禁失败、归档含故事缺声明债务 |
| `byBlueprint[]` | 分蓝图故事/场景覆盖与缺声明故事数 |
| `stories[]` / `missingStories[]` | 每故事声明覆盖、缺失场景、`declaredByChanges`、关联 change |

**2026-12-26 本轮实测（含 O11 与本次新故事声明）**：

- 蓝图 55 · 故事 546 · 场景 1218 · 已声明 371（30.5%）· 完整覆盖故事 158/546 · 缺声明场景 847
- Change 1561：有声明 74 / 无声明 1487 / 声明无效 1 · open 0（缺声明 0 / 门禁失败 0）· 归档含故事但缺声明 134
- `long-term-collaboration`：5/27（18.5%）声明覆盖；`us-collab-metrics-regression` 2/2 完整覆盖、`us-collab-bdd-acceptance-coverage` 3/3 完整覆盖；其余 10 条故事仍缺 22 场景
- 缺声明最多的蓝图：`agent-rbac` 0/88、`tide` 67/130、`wanxing` 0/46、`conversation-outcomes` 0/38、`education` 0/34

## 4. 门禁与归档边界

1. **立账/检查**：`node scripts/check-product-blueprint.mjs changes --strict`
   - open change 缺/漏场景 → `SCENARIO_NOT_DECLARED` error，退出 1；
   - 全声明 → 通过；
   - 归档历史保持 warning/冻结，不新增覆盖 error。
2. **归档前最后一道**：`scripts/tide-archive-sweep.mjs`
   - `archiveDecisionFor({cardStatuses, strictOk, acceptanceOk, acceptanceReason})` 在 `acceptanceOk=false` 时返回 `ready:false`、`reason` 含 `acceptance coverage missing`；
   - `main()` 对每个候选 open change 调用 `evaluateChangeAcceptanceGate` 后把结果传入归档判定；
   - 因此即便卡全 done 且 `openspec validate --strict` 过，缺场景声明的 change 也不会被静默归档。
3. **O11 补齐**：`openspec/changes/archive/2026-12-26-facet-collab-metrics-regression/acceptance.yaml`
   - `ac-collab-trend-consecutive` → `node --test --test-name-pattern="O11 trend" test/collab-metrics-core.test.mjs facet/collab-metrics-routes.test.mjs`（实测 3 pass）
   - `ac-collab-compare-usability` → `node --test facet/observability-html.test.mjs test/collab-metrics-regression-pg.test.mjs`（实测 5 pass + 1 PG gate skip）

## 5. 读面与看板

- `buildBoard` 读取本地所有 change（含归档）的 `acceptance.yaml` 声明，作为 `declarations` 传给 `boardDocument`；跨仓 story 的声明当前不读取（读面按本地声明统计，不会伪造成已声明）。
- `boardDocument` 新增：
  - 每故事 `scenarioCoverage: {total, declared, missing[]}`（未传 `declarations` 时为 `null`）；
  - 顶层 `acceptance: {available, stories, scenarios, declared, missing, storiesFullyDeclared, coverageRatio}`。
- `GET /api/tide/stories`（`facet/tide-human-board.js::buildStoryPanorama`）透传：
  - 顶层 `acceptance` 汇总；
  - 每个 `products[].index[]` 的 `scenarioCoverage`（与既有 `scenarios` 执行证据覆盖并列，互不混淆）。
- `observability.html#bdd-acceptance`：
  - 头部 pills：场景声明覆盖、完整覆盖故事、已声明场景、缺声明场景；
  - 四张卡：故事全场景声明、场景声明覆盖、缺声明场景、未完整覆盖故事；
  - 表格：按缺声明场景数排序的前 60 个未完整覆盖故事（故事、声明覆盖、证据覆盖、缺声明场景、verdict）；
  - 读不到 `acceptance.available=true` 时在 `#bdderr` 显式报错，卡片与表格清空。
- 本层只读 `acceptance.yaml` 声明，不改变 `storyVerdict` 四态判定与 gate 四项检查。

## 6. 与 GitHub CI verify 映射的关系（解耦契约）

用户方向：软件层 verify 走 GitHub CI 模式，CI 产出每次最新 raw 证据，Tide 侧通过「映射」消费。既有实现已按解耦设计：

- **CI 只产 raw**：`scripts/tide-import-raw-evidence.mjs` 导入 `ci-evidence-raw`（截图/视频/日志/测试报告 + run 元数据 + sha256/bytes）。
- **Tide 侧受管映射**：
  - 规范映射位置：`openspec/changes/<change>/notes/verify-evidence-map.json`（schema `verify-evidence-map/1`，`lib/verify-evidence-mapping.js`）；
  - `scripts/tide-map-evidence.mjs --init-map / --check / --raw <dir> --workspace <dir>` 生成并编译 `verify-evidence-bundle-spec/1`，由 `lib/verify-evidence-map.js` 按 sha256/bytes 重新校验 raw 后产出 `verify-evidence-bundle/1`；
  - bundle 可带 `storyId` 与 `scenarios[].id`（场景 id 与蓝图 `<story>.<scenario>` 口径对齐），gate check id 为 `verify-evidence-bundle`。
- **与 BDD 声明覆盖的边界**：
  - `acceptance.yaml` 回答「这个 change 承诺为哪些故事场景产证据」；
  - `verify-evidence-map/1` 回答「CI 这次跑的 raw 材料如何映射到场景证据包」；
  - 两者都沿同一蓝图 story/scenario id 对齐，但本层不把 CI 输出直接当成声明覆盖，也不把声明覆盖率当成已执行证据；
  - 当前仓库检出内 canonical `verify-evidence-map.json` 数量为 0（另一会话的 CI 模式与产物在各自 change/工作树推进）；本轮保证字段与 id 口径兼容，后续迭代再把 `verify-evidence-bundle/1` 的 scenario 结果接入 `storyVerdict` 证据来源（映射进 gate acceptance / sidecar evidence），并在看板分开显示「CI 映射证据覆盖」。
- 参考：`docs/verify-evidence-bundle.md`、`lib/verify-evidence-mapping.js`、`lib/verify-evidence-map.js`、经验记录 `github-ci-raw-evidence-tide-verify-mapping.md`。

## 7. 测试入口

```sh
node --test lib/story-acceptance-audit.test.js scripts/test-story-acceptance-audit.mjs
node --test scripts/check-product-blueprint.test.mjs scripts/test-archive-sweep-gate.mjs
node --test lib/story-verdict.test.js facet/tide-human-board.test.mjs facet/observability-html.test.mjs scripts/tide-blueprint.test.mjs
```

## 8. 下一步（按优先级）

1. **分批补声明**：用审计清单先补缺声明最多的蓝图（agent-rbac / tide / wanxing / conversation-outcomes / education），每条声明绑定真实可跑的测试/命令；归档历史按批补 `acceptance.yaml`，降低 `archivedWithStoriesMissingDeclarations=134`。
2. **Goal Loop 消费覆盖缺口**：scanner 把「故事缺声明/部分声明」作为验收缺口候选（带 storyId + missingScenarios），让自迭代 loop 自动产出补声明 change，而不是只手写。
3. **CI 映射证据接入**：把 `verify-evidence-bundle/1` 的 `storyId` + `scenarios[].result` 作为 `storyVerdict` 的合法证据来源之一（保持 raw→mapping→bundle 解耦，声明覆盖不变），并把 CI 映射证据覆盖率单独展示在看板。
4. **跨仓声明读取**：`buildBoard` 的 `loadRepoChanges` 扩展读取兄弟仓 change 的 `acceptance.yaml`，避免跨仓故事声明覆盖被本地口径低估。