# Design

## Context

见 `proposal.md` — Why。关键约束来自既有规格与真源：

- `agent-materials-plaza` 规定入口视图为**五语静态叙述**，且 **MUST NOT 嵌全量素材目录**；叙述须在 catalog 全部不可达时仍完整渲染。新章节必须遵守这两条——所以能力域总览是**静态、不拉取**的。
- `pack-domain-taxonomy` 已有「领域」受控词表——那是**素材的业务归类**（投资/风险/法律…），按 pack 多值声明。本变更的「**能力域**」是**平台基础设施能力面**（数据/爬虫/文档/视频/记忆/通信…），二者**正交、不共用字段**。命名上用 `capability-domain`（能力域）明确区分 `domain`（领域）这两个词。
- 现有 `site-plaza/generated/catalog.json` 只有五素材种的条目，**没有**任何「能力域」维度；按域去数素材会凭空造数。故不派生计数。

## Goals / Non-Goals

**Goals:**
- 广场入口出现一个**能力域总览（整体解决方案）**首章：一眼看全平台能做什么，每域如实标注入口与边界。
- 单一真源：一份人工策展的 `capability-domains.json`，与 catalog 分家。
- 五语、静态、降级安全；机器面同步可读。

**Non-Goals:**
- 不改 catalog API、不改五素材种、不加 plugin 种。
- 不按能力域统计素材数量（无映射，硬算即造假）。
- 不把官方站 `fd-official-web` 的 `domains.json` 合并进来或反向驱动——那是营销站的「领域」页，属另一个真源与另一个仓；本变更只在谦面内自足。（同步两个面是后续独立议题，见 Open Questions。）

## Decisions

### D1 能力域是**人工策展**的单一真源，不从 catalog 派生
`site-plaza/capability-domains.json` 存一份受控列表。理由：能力域是**产品决定**（服务面），catalog 里没有也不该有这个维度；CDN 静态渲染又要求零拉取。备选「从 catalog 按 marketCategory 聚合」被否——映射不存在，聚合结果会是造出来的数字。

### D2 新增独立能力 `capability-domain-map`，而非塞进 `agent-materials-plaza`
vocabulary（词表 + 每域形状）自成契约，可独立演进（加域、改五语、加边界），与广场页面骨架解耦；`agent-materials-plaza` 只负责「入口视图新增这一章」的排版契约。这与项目已有拆分（`pack-domain-taxonomy` 与 `agent-materials-plaza` 分开）一致。

### D3 位置：作**叙述首章**，在 hero 之后、素材叙述之前
「整体解决方案」应当先给出全貌、再拆素材。故新章节 `#capabilities` 置于 `#materials` 之前。这改动 `agent-materials-plaza` 的固定顺序要求——已在 delta 里如实 MODIFY。

### D4 卡片形状 = 名称 + 一句话 + 入口 + 边界 + 簇
每域一张卡，字段：
- `slug`、五语 `labels`、五语 `summary`（一句话定位）
- `cluster`（4 簇之一，用于分组与视觉分区）
- `entry`：`{kind: web|console|a2a|internal, url?}`——`internal` 或无 url 时**不渲染链接**（像官方站对 internal 域「不给死链」的纪律），避免死链
- `boundary`：一句话说明这域**不**负责什么（诚实纪律，防越界宣传）
每卡可选一个「看本域素材 →」指针进 `#inventory`（**不带数字**）。

### D5 五语 v1：zh-CN 与 en 人工撰写，es/fr/ja 先镜像 zh-CN 源文本
遵循平台既有诚实纪律（catalog 注释「未覆盖语种回填 zh 源文本，绝不机翻」）。locale parity 闸只要求**五个键都在**，不要求五语各不相同。es/fr/ja 的正式译文列为后续人工任务（Open Questions），不阻塞本变更。

### D6 能力域簇与清单（v1，策展，可在 apply 期微调）
| 簇 | 能力域 | 入口（如实，apply 期逐一核验） |
|---|---|---|
| 供给 | 数据获取与分析 | DAAS / `mcp.finddatatech.cloud` |
| 供给 | 爬虫平台 | 内部（industry-crawl pipeline） |
| 供给 | 法律文本（识律） | `lex.finddatatech.cloud` |
| 创作 | 文档处理 | 文档模型（壹座 Documents） |
| 创作 | 视频生成 | HyperFrames / VAAS render |
| 创作 | 文件系统·编码工作区 | 壹座 coding workspace |
| 协同与记忆 | 智语·协同通信（含 IM 群桥 / 网站嵌入） | `zhiyu.finddatatech.cloud` |
| 协同与记忆 | 永忆·记忆 | `yongyi.finddatatech.cloud` |
| 协同与记忆 | 客服台（Chatwoot） | `desk.finddatatech.cloud` |
| 运行与市场 | 萬星·运行时与连接器 | 萬星控制台 |
| 运行与市场 | 壹座·集群编排与团队 | `agent.finddatatech.cloud`（若内部则链less） |

具体每域的 `summary`/`boundary`/`entry` 以 apply 期真源核验为准；设计只锁定**簇的维度与卡片形状**，不把文案写死在此。

### D7 机器面同步
`plaza-export.mjs` 把能力域写入 `generated/llms.txt` 与 `generated/infrastructure.md`（AI 读者与静态读者同源），格式与现有 machine face 一致。

## Risks / Trade-offs

- [locale parity 闸变红] → 所有新键一次补进五语文件；`test-plaza-site.mjs` 断言五键齐在，红则 CI 拦下。
- [入口 URL 腐烂/内部域死链] → apply 期逐域核验；`internal`/无 url 不渲染链接；机器面与卡片同源。
- [与官方站 `domains.json`、`pack-domain-taxonomy` 概念混淆] → 命名 `capability-domain` 明确「能力面」；spec 里写死「与领域轴正交」；不引用官方站数据。
- [两处展示面漂移（官方站领域页 vs 谦面能力域）] → 本变更刻意不共享数据；漂移是已知取舍，记入 Open Questions。
- [策展清单腐坏] → 单一 JSON 真源 + 五语 parity + 机器面同源，改一处三面同步。

## Migration Plan

纯静态增章：新增 `capability-domains.json`、在 `index.html` 插入 `#capabilities`、`script.js` 加 `renderCapabilityDomains()`、`style.css` 加卡片样式、五语 locale 补键、export 写机器面、两个测试加断言。无数据迁移、无接口变更。回滚 = revert 上述文件（纯代码回滚，无副作用）。

## Open Questions

- es/fr/ja 的**人工**译文何时补？（v1 回填 zh 源已满足 parity 闸，不阻塞。）
- 官方站 `fd-official-web` 的「领域解决方案」页与本「能力域」页长期是否应收敛为同一真源？（本次刻意不做，留待独立 change。）
- 每域是否最终要能「按域筛素材」？需要先从策展给 pack 打能力域标签（新映射）——属未来变更，不在本变更范围。
