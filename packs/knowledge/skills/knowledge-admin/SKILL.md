---
name: knowledge-admin
description: 知库（fd-knowledge 知识库）的管理操作：检索、写入与审核、对外发布两态、临时开放（带过期）、人/agent 两种入口。当用户说「查知识库」「发布知识页」「审核知识」「临时开放知识」「知库怎么管」时使用。
allowed-tools: Bash(knowledge:*), Bash(curl:*)
license: MIT
---

# 知库管理（knowledge-admin）
> **第 0 步：入口自检**：先跑 `command -v knowledge` 与 `knowledge --help` 确认 CLI 在；服务面探 `curl -s -o /dev/null -w '%{http_code}' $KB/api/knowledge/search?q=probe`。任一失败按「状态分支」降级（壹座 /knowledge 面板可替代）。

## 入口分型：两条进入路径

- **模糊进入**（用户没点名，说「记忆/知识怎么管」「开个记忆」这类）：先从缺口判断层——问自己「用户要的是哪一层」（专属/pack/全库；检索/发布/审核），再走对应命令；判不准就读现状（`memory_overview` / `knowledge search`）再决定。
- **明确点名**（用户说了「给 X 岗位开只读记忆」「把 Y 页发布」「建临时 feed」这类具体动作）：直接走对应章节的命令，不再自行选层。

知库是「Markdown 为源 + 全文检索 + 人工审核 + 双协议暴露」的知识库。

## 一、检索（只读，人人可用）

```bash
knowledge search "关键词" --limit 10     # CLI 全文检索
knowledge get <id>                        # 按 id 读全文
```

MCP 面（stdio 或 streamable-http）暴露 4 个只读工具；HTTP REST 在 `/api/knowledge/*`。
**索引未就绪**时检索返回 `knowledge_index_not_ready`（不是空命中）——先 `knowledge serve`
或调 `POST /api/knowledge/reindex`。

## 二、写入与审核（写面需鉴权）

- 写入：`POST /api/knowledge/pages`（或 `knowledge create`），新页进入审核队列。
- 审核：`POST /api/knowledge/review/accept/<id>` 或 `/review/ignore/<id>`。
- **铁律**：写入不直改正式区；审核通过的页才进入可用集合——ignore 的页不出现在检索。
- **CLI 没有 feed 子命令**（截至 0.1.3）：临时开放走下面的 REST 配方，别编 `knowledge feed`。

## 三、对外发布（两态）

```bash
# 打对外（publish-public）：公网读面可见
curl -X POST "$KB/api/knowledge/pages/<id>/publish-public" -H "Authorization: Bearer <token>"
# 撤销（DELETE）：回不可见
curl -X DELETE "$KB/api/knowledge/pages/<id>/publish-public" -H "Authorization: Bearer <token>"
```

内部页**默认不对外**；发布是显式动作、撤销也是——没有「自动公开」。

## 四、临时开放（切片 + 过期）

```bash
# 建 feed：只读切片 + 过期时间
curl -X POST "$KB/api/knowledge/feeds" -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"id":"tmp-<why>","label":"临时协作","slice":{...},"expiresAt":"2026-12-20T00:00:00Z"}'
# 列 / 吊销
curl "$KB/api/knowledge/feeds" -H "Authorization: Bearer <token>"
```

**负例（禁止）**：不设 expiresAt 的永久 feed；把内部 ADR 放进对外切片。

## 五、人在哪管（可视化面板）

- **壹座** `/knowledge`（权威管理界面：列表/筛选/审核/发布），由 `packs/knowledge` 声明导航入口。
- 产品站 `knowledge.finddatatech.cloud` 是落地页，不是管理面。

## 六、agent 在回合里看到的知库

舰队成员的回合上下文按 `knowledge_profile.knowledge` 配置注入 ≤3 条命中（`【知库】<标题>（<id>）：<摘录>`）；
`knowledge.enabled: false` 可关闭；`types` 白名单按岗过滤（避免把内部 ADR 灌进对外岗）。

## 七、纪律

- **先查再写**：`knowledge search` 查重，别重复建页。
- 写后走审核，不绕过 review 直改正式区。
- 发布前确认页面无内部信息（publish-public 是公网可见）。

## 输出
每次管理操作的收尾报告：
- 做了什么（建了哪个 feed / 改了哪个分区 / 发了哪页）与它的标识（feed-id / namespace / page-id）。
- 验证结果（healthz 200 / search 命中数 / publish 后读面状态）。
- 判不出或失败时报告缺什么、下一步是什么，不把「命令跑过」当「已生效」。

## 输入
需要三件事：**对象**（page id / 检索词 / feed id）+ **动作**（查/写/审/发/临时开）+ **范围**（哪些页面前台可见）。缺省推断：对象缺省从用户给的关键词 search 推断；动作缺省取只读（查）。歧义时：检索多个候选页（ambiguous）必须列出 id 让用户选，询问用户，不猜。

## 状态分支
- **If 服务不通**（healthz 非 200 / CLI 不在）：不硬磕——报告哪个面不通、建议的恢复动作（`launchctl kickstart gui/$(id -u)/com.finddata.yongyi-server` 对永忆；`knowledge serve` 对知库），并给只读替代（Portal / REST）。
- **If 令牌/鉴权失败**（401/403）：说明该操作需要什么身份（person token / deployer key / admin），不猜不借别人的。
- **If 目标不存在**（feed/page/pack 未找到）：先列现状（feed list / search）再让用户点名，不创建重复物。
