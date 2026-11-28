# 零 MCP 声明包的 persona 判断表（2026-11-27 生产实测）

来源：cell `1da519d4c1c0bf89` 的 `app.db` `installed_packs`，59 个已装包里 13 个
`manifest.mcpServers === []`，推出 24 个 persona。逐个读 persona 原文判断它实际要什么。

**结论：不能一刀切「显式空」。** 多数角色文本明确要工具，只是包没写声明。

| persona | 包 | persona 原文关键句 | 判断 | 应声明 |
|---|---|---|---|---|
| company-ceo | 公司式舰队 | 用 escalate 拍板、收尾 report_status | 只要平台义务 | `[]` |
| company-invest | 公司式舰队 | 收尾 report_status | 只要平台义务 | `[]` |
| company-oss | 公司式舰队 | 「用可用的抓取工具取真数据」 | 要抓取 | `websearch`（或抓取类） |
| content-editor | 内容工厂舰队 | escalate + report_status | 只要平台义务 | `[]` |
| content-planner | 内容工厂舰队 | 「用可用的搜索工具巡视热点」 | 要搜索 | `websearch` |
| content-writer | 内容工厂舰队 | 「用可用的文档与搜索工具」 | 要文档+搜索 | `library`, `websearch` |
| service-lead | 客服护航舰队 | escalate + CRM 客情 | 要 CRM | `chatwoot`/`connector` |
| service-agent | 客服护航舰队 | 「用可用的 CRM 客服工具处理工单」 | 要 CRM | `chatwoot`/`connector` |
| service-qa | 客服护航舰队 | 「用可用的 CRM 客服工具读最近答复」 | 要 CRM | `chatwoot`/`connector` |
| intel-chief | 情报站舰队 | escalate + report_status | 只要平台义务 | `[]` |
| intel-tech | 情报站舰队 | 「用可用的搜索工具巡检科技面」 | 要搜索 | `websearch` |
| intel-market | 情报站舰队 | 「用可用的行情与搜索工具」 | 要行情+搜索 | `websearch` + 行情源 |
| brief-agent | LLM判据探针 | 「你是简报岗。」 | 只要平台义务 | `[]` |
| ticket-triage | 客服工单分诊 | 「按类型与紧急度分派」 | 只要平台义务 | `[]` |
| ticket-resolve | 客服工单分诊 | 「先查已知问题库再答复」 | 要知识库 | `library` |
| content-draft | 内容工厂 | 「产出草稿供人定稿」 | 只要平台义务 | `[]` |
| intro-guide / intro-yizuo / intro-lex / intro-wire / intro-facet / intro-constellation | 壹座产品介绍 | 纯介绍文本 | 只要平台义务 | `[]`（6 个） |
| tb-triage | Builder 建队队 | 「派给团队架构师（dispatch）」 | 平台义务（dispatch 在 fleet） | `[]` |
| builder | 分身工坊 | 由 facade-builder-guide 技能定义 | 待定（可能需 facet 工具） | 需人判断 |

## 为什么这样安全

`trimServersToFace` 有平台义务豁免：`fleet`、`fleet-architect`、`fd-memory` 在任何裁剪下都保留。
这 24 个 persona 全部调 `report_status`/`escalate`，都在 `fleet` 里 ⇒ 声明空不会让任何一个「报不了数」。

## 为什么不能自动套用

若把「包零 MCP」一律当成「不买集成」，`intel-tech`/`service-agent` 等会丢掉搜索/CRM，
从「背了 13 个 server」变成「缺了真正要用的那个」——比现状更糟。
所以只有角色**自己写了空声明**才裁。

## 落地顺序

1. 先在包源（`paas/docs/*.seed.json` 与市场 pack_versions）补 `resources.mcpTools`
2. 再重装/升级到 cell，触发 profile 重合成
3. 用注入面日志核对：目标 persona 的 server 数应从 12–14 降到 3–5

## 追加结论（2026-11-27 复核）：那 9 个角色不该被声明

复核 persona 原文发现，需要集成的 7 处措辞统一是「用**可用的** X 工具」：

| persona | 原文 |
|---|---|
| intel-tech | 用可用的搜索工具巡检科技面 |
| intel-market | 用可用的行情与搜索工具巡检市场异动 |
| service-agent | 用可用的 CRM 客服工具处理积压工单 |
| service-qa | 用可用的 CRM 客服工具读最近答复 |
| content-planner | 用可用的搜索工具巡视热点与竞品动态 |
| content-writer | 用可用的文档与搜索工具 |
| company-oss | 用可用的抓取工具取真数据 |

「可用的」是作者刻意的措辞：**不绑定具体 server，交给部署决定**。
同一个模板在不同客户 cell 上，搜索/CRM 可能是不同的 server（`websearch` / `fd-info` /
`chatwoot` / 连接器），写死一个会让模板在别的部署上失效。

因此给它们声明具体 `mcpServers` **违背原意**，且会把「用可用的」降级成「只能用这个」。

⇒ 这 9 个角色保持未声明（全量面）。48.3% 的 ≥12-server 回合里，有一部分是
**设计上不可避免**的，不是缺陷。真正可回收的是已经声明空的那 13 个角色。

如果将来要收窄这 9 个，正确做法不是写死 server 名，而是给部署提供一个
「这个 cell 的搜索/CRM 是哪几个 server」的映射，由模板按映射解析——那是另一个
change，不在本次范围。

## 口径修正（2026-11-27 复核）

早先记的「17.7% 的回合没有 member profile」是**我的统计错误**：profile 目录名是
`member-user.preset-2`，而 turn 事件里的 `preset_id` 是 `user-preset-2`（`rosterPresetId`
做的归一化），我用字符串直接对表，把同一批人算成了「没有 profile」。

真实的无 profile 人群是 **`preset_id IS NULL` 的回合**，30 天 559 个（约 3.9%）：
cron 532 / manual 23 / delegation 4。这些回合不经过 preset 解析，因此拿基线的 13 个 server。
数量小，不是主因。

## 生产健康趋势（2026-11-27 复核，cell 1da519d4）

| 周 | 回合 | 失败 | 失败率 |
|---|---|---|---|
| 2026-44 | 4044 | 3003 | **74.3%** |
| 2026-45 | 2856 | 754 | 26.4% |
| 2026-46 | 3631 | 653 | 18.0% |
| 2026-47（本周） | 2180 | 283 | **13.0%** |

**更正**：此前报的「37.6% 失败率」是全期均值，把 11-05～11-09 那场额度事故
（2487 行 `budget_exhausted`，当时 `error_kind` 还被误标成 `other`）算了进去。
按周看，系统已经恢复：本周 13.0%，额度类失败本周为 0。

本周 13% 的构成（283 个失败回合）：
- `model_upstream` 100 —— 其中 `Connection error.` 78、429「上游账号队列满」59
- `other` 91（含上述文本未归类的）
- `timeout` 88 —— 其中「budget soft stop」68（回合跑满时间预算被叫停）
- 其它 4

⇒ 当下要治的是**上游可用性**（连接/队列）与**单轮时间预算**，不是额度，也不是 pack 注入面。

## 一次真实的发布事故（2026-11-28）

镜像构建通过、推送成功，但**冒烟测试失败**在 120 秒后：

```
ERR_MODULE_NOT_FOUND: file:///app/lib/team-structure.js
[local-services] startup error: server server-js did not become healthy
```

根因：`lib/fleet-ops-manager.js` 本来就提交在仓里，但它 import 的
`lib/team-structure.js` **从未被提交**——11.4K 的文件一直在工作区里，却不在
`origin/main`，因此也不进快照。这份模块因此从上线以来就是**不可加载的**，
这正是它一直「零调用方」的原因：谁 import 它，服务就起不来。

我的 `ca859f13e` 第一次真的 import 了它（驾驶舱 repairs 读面），于是把
「一个文件没提交」变成了「生产起不来」。

两条可复用的判据：

1. **CI 的镜像冒烟测试（curl /api/config）能抓住这类问题**，而单测和 lint 抓不住——
   单测只跑被 import 的那部分，ESM 的 `ERR_MODULE_NOT_FOUND` 要到真的加载才暴露。
2. **检查「新模块是否已跟踪」要在提交前做**，不能只看 `git status`（它对未跟踪文件
   不报错，而 `git add <目录>` 也可能漏掉）。机械判据：
   `git cat-file -t origin/main:<path>`，返回 fatal 就是没进去。
