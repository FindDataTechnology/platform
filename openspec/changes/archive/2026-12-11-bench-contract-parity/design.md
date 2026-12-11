# Design

## Context

见 proposal.md — Why。实现形状由四个事实决定：

- **消费方形状可静态提取**：`bench-ops-client.js` 的四函数各自拼路径（`/api/v1/distribution/${domain}/work-orders` 等），`machineAuthHeaders` 明确 `X-Consumer-Token`；`bench-proposal-client.js` 有 `session`/`machine` 双模式（`/api/d/` vs `/api/v1/distribution/`）与两套凭据。都可按源码文本+轻正则解析。
- **生产方形状可静态提取**：`distribution.py` 用 `@read_only_router.get("/api/v1/distribution/{domain_key}/ontology", …)` 装饰器路径 + Pydantic 模型类（`registry_client.py` 与 `distribution.py` 里都有模型）。不需要运行 Python——按装饰器与 class 定义做文本解析即可，避免引入 Python 运行时依赖。
- **坐标教训**：`check_domain_render_parity.mjs` 的三个 import 指向 `paas/`（旧 checkout），恒 exit 1。本闸直接以 `paas-tide/` 为根，law-bench 路径经维护根解析。
- **方言语义已有文档**：`bench-ops-client.js` 头注释把「machine 面只认 X-Consumer-Token；proposal 面认 Logto」写成过 bug 史——闸把这层做成断言而非注释。

## Goals / Non-Goals

**Goals:**
- 路径/字段/认证面三类漂移可机检
- green baseline：现状钉住，任何一侧动即红
- resolver 合并为单源
- facet 客户主视图最小补齐（复用既有模式）
- 闸进 CI，且「能跑绿」有证据

**Non-Goals:**
- 不做运行时契约测试（那要起两个服务；本闸是静态对拍，运行级验证由两侧各自 e2e 承担）
- 不做 OpenAPI 生成（生产方无稳定 OpenAPI 出口；静态解析足够抓字段/路径漂移）
- 不改 bench 协议本身（`docs/domain-proposal-contract.md` 仍是理论上游；本闸是它的可执行影子）
- 不在本 change 迁 registry 规格（下轮）

## Decisions

### D1 静态解析而非运行时对拍

**选择**：闸读源码文本（Node 正则 + 轻量行扫描），两侧都不启动。

**理由**：CI 里起 law-bench（Python + DB）成本高且脆；字段/路径漂移靠静态提取已足够覆盖。**代价**：解析器对代码风格敏感——用「测试夹具双书」兜住（改一个字段名必红）。

**备选**：OpenAPI 对拍——被否（生产方无稳定出口，且生成步骤本身是新的漂移面）。

### D2 green baseline 先行

**选择**：第一次落地时把现行两侧差异做成**显式基线清单**（写在脚本里的 KNOWN_DIVERGENCES，每条带理由），基线之外才红。日后收敛基线、不许新增。

**理由**：现状可能已有细微不一致（人工对拍时代留下的）；一上来要求零差异会把闸变成恒红（正是 domain 闸的死法）。基线清单让「已知的债」可见且不增长。

### D3 resolver 合并保留旧导出

**选择**：`lib/bench-config.js` 新导出 `resolveBenchConfig`；`resolveConfig`/`resolveOpsConfig` 改为薄包装（delegate），行为逐字段一致。

**理由**：两个 client 的测试大量直接调旧函数；改签名会连带改测试（不必要的风险面）。薄包装零行为变化。

### D4 facet 主视图复用 console cards

**选择**：`facet/web/src/` 加一个 `BenchResourcesSection`，按域渲染卡片（已发布概念数、覆盖率、可见性徽标），复用既有 Card/StatusPill 模式与 facet 卡片字段；数据来自既有 `/api/v1/distribution/{domain}/ontology` 摘要端点（经 facet 代理或直连配置）。

**理由**：spec `facet-bench-resources` 的产品面已定；实现薄，补齐不需要新框架。

## 反例与失效模式（闸自身如何被验证——四个活案例）

闸的价值在于「能红也能绿且有人看」。本仓一周内的四个实例分属**两种失效形态**：

**形态 A：闸自己坏了（可运行性）**
1. **2026-12-10 `check_domain_render_parity.mjs` 恒红**：import 坐标停在旧 checkout（`paas/` 落后 2048 commits），`cardEvidenceState` 不存在 → 闸从未真正在守三面一致。根因：闸的坐标系统没人审视。
2. **2026-12-07→12-10 `test-public-snapshot-test-parity.mjs` 恒红**：builder 脚本 12-07 加的自校验正则（c0232ca6b）污染了闸的解析锚点（`indexOf('const EXCLUDE_PATHS =')` 先命中的是正则字符串），解析出 0 条 → 自检自身红三天无人发现。根因：解析器锚点与目标源码形态共享前缀，且缺少「解析结果健全性断言」。

**形态 B：被判对象结构变了，闸的取样面没跟上（判据域窄化）**
3. **2026-12-11 `check-i18n-split.mjs` 恒红（CI 实跑）**：闸只读 `index.html` 的 `<script src>`（1 个文件）作为 "entry chunk"，而 en fallback 被 rollup 拆进 `i18n-*.js`——entry 的静态 import，经 `modulepreload` 加载（modulepreload 属于 first paint）。split 本身是好的（源码 `i18n/index.ts` 完全符合 fix 提示的形态），闸却判红。根因：闸立时（2026-11-24）entry 是单文件，后续 vite 拆块策略变化，取样面没跟上。

**正向案例**
4. **2026-12-11 snapshot 闸复活后即刻抓真**：`test-public-snapshot-test-parity.mjs` 修复后立即抓到当晚新写的 `test-snapshot-message-map.mjs` 读被排除文件（守卫缺失）。根因：这个类别的缺陷仍在持续产生——闸的存在有真实增量。

由此固化为本闸（bench-contract-parity）的四条自检纪律：
- **解析健全性断言**：闸必须断言「解析到的条数 ≥ 下界」且「首条等于已知值」（如客户端解析必须命中 `/api/v1/distribution/` 前缀），0 条解析 = 红，不许静默绿。
- **坐标自证**：闸输出两侧 parsed counts（客户端路径数/生产方路由数），评审可一眼看出两侧都被真读到。
- **取样面复检**：闸的取样面（读哪些文件）必须与其名声一致；两岸任一岸的构建/分块结构变化时，闸要能自证「取样面仍覆盖被判对象」（如 i18n 闸应数 modulepreload，而非只数 script 标签）。
- **复活演练**：落地时人为改一字段验证闸真红（tasks 1.2 的夹具双书），并在 notes 留档证据。

## 落地修正（实现时打的两处事实补丁）

1. **生产方没有 Pydantic 模型**（对本文件 Context 第 8 行的修正）。`distribution.py`
   的 handler 是 `payload = await request.json()` 再 `payload.get("…")`，没有模型类可解。
   所以「模型字段集」改为**静态提取 handler 实际读取的键集**。这不是降级：模型里有、
   handler 不读的字段，客户端发了也白发，键集比模型更贴近真实契约。
   附带效果：字段断言区分的不是「生产方能不能解析」而是「生产方会不会用」。
2. **生产方路由不止 distribution.py**：会话面的 `GET /api/d/{domain_key}/proposals`
   住在 `console.py`。`PRODUCER_SOURCES` 因此是两文件，认证面也从 `auth/deps.py`
   补读（`authorization` / `x-api-key`）——只看 distribution.py 会把会话面误判成
   「客户端多发了一条不存在的路径」。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 静态正则脆弱（格式变化误报/漏报） | 夹具双书（配套→绿、漂移→红）；解析器只锚定装饰器/常量形态，不追任意代码 |
| law-bench 不在本机 → 闸只能 SKIP | 显式 SKIP 状态进报告；CI 主机（有维护根）跑全量 |
| 基线清单被滥用为橡皮图章 | 基线每条带 reason；评审要求「新增基线 = 一次评审事件」 |
| facet 主视图需要 bench 端点可达 | 未配置时如实「未接入」（沿用既有 facet degrade 模式） |

## Migration Plan

1. `scripts/bench-contract-parity.mjs` + 夹具测试（先以现行两侧跑出 green baseline）。
2. `lib/bench-config.js` 合并 resolver；两 client 改引用（回归测试全绿）。
3. `BenchResourcesSection`（facet）最小实现 + 未接入态。
4. CI step 接入。
5. 归档；主 specs 增 `bench-contract-parity`。

## Open Questions

- facet 主视图走代理还是直连 bench 端点——默认「经 facet 代理（同 facet 其他读面）」，如代理不存在则直连 + 配置门。实施时按 facet 现状就近选，不阻塞。
