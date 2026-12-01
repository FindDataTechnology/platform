# Proposal

## Why

谦面广场（壹座·智能体素材广场）目前只认识**素材**这一种对象——`pack / skill / mcp / facade / official-data` 五个种。但平台真正的**能力域**（智语、永忆、文档处理、视频生成、爬虫平台、文件系统·coding、数据获取与分析、萬星连接器、客服台…）是**服务面**而不是可装素材，广场里一格都放不下：智语被收窄成营销站上一个「严肃社交」标签，永忆在场里 0 次出现，IM 群桥与 Chatwoot 客服台散落在别的板块。结果客户与 AI 都没有一个地方**一眼看全平台能做什么**——「整体解决方案」缺一个总览面。

## What Changes

- 新增受控的**能力域词表**（`capability-domain-map`）：一份人工策展的单一真源，每域携带 `slug` + 五语标签 + 一句话定位 + 如实主入口（站点/A2A/控制台；内部域不给死链）+ 边界说明 + 所属簇。它与既有 `pack-domain-taxonomy` 的「领域」轴正交：那个是素材的业务归类，这个是平台的基础设施能力面。
- 谦面广场入口视图新增一个**能力域总览章节（整体解决方案）**，作为叙述的**首章**：按簇呈现每一能力域一张卡，静态渲染、不依赖任何素材拉取。
- 五语（zh-CN/en/es/fr/ja）覆盖新增文案键，过 locale parity 闸。
- 机器面（`generated/llms.txt`、`generated/infrastructure.md`）同步列出能力域，供 AI 读者读取。
- 不引入任何「素材数量按域统计」的派生（当前 catalog 无此映射，硬算即造假）；每张卡只链到该域真实入口与市场。

## Capabilities

### New Capabilities
- `capability-domain-map`: 平台能力域受控词表与其呈现契约——每个能力域是什么、入口在哪、边界是什么，作为「整体解决方案」总览的单一真源。

### Modified Capabilities
- `agent-materials-plaza`: 入口视图的固定叙述顺序新增「能力域总览」首章；仍为五语静态、不嵌全量素材目录。

## Impact

- 代码/资产：`site-plaza/index.html`、`script.js`、`style.css`、`locales/{zh-CN,en,es,fr,ja}.json`，新增 `site-plaza/capability-domains.json`；机器面 `site-plaza/generated/llms.txt` 与 `infrastructure.md` 及生成链路 `scripts/plaza-export.mjs`。
- 测试：`scripts/test-plaza-site.mjs`、`scripts/test-plaza-export.mjs` 增加能力域章节与五语键的断言。
- 无外部依赖；不改 catalog API、不改既有五素材种。
