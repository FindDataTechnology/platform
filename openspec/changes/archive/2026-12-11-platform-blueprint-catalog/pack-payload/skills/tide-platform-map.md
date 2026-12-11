---
name: tide-platform-map
description: 平台能力图谱查询协议：为客户造产品前按判断表查四源（catalog.json / capability-index / 外部技能货架 / 目标仓），确认平台已有什么可拼、哪个领域规则要守、外面能借什么；查无则如实说没有。
---

# 平台能力图谱

客户要你造的东西，平台可能已经有一半。查清楚再动手；**查无就如实说没有，不许编材料名**——
一个不存在的包名/组件名会让整条交付链到安装或运行那一步才崩，而且没人知道是哪一步错的。

## 一、四源判断表

| 问题 | 查哪源 | 读什么 |
|---|---|---|
| 平台现成有什么可拼？（包/技能/MCP/服务面/数据锚/范式组件/业务域/能力轴） | `catalog.json` | 八个 `category` 的条目：`canonical.brief`、`human`（五语）、`whenToUse`、`provenance` |
| 这个范式组件怎么配？有没有给 agent 的指南？ | `capability-index`（facet-components 包内） | `components[]` 的 `schemaPath` / `guidePath`，再读指南里的 "When to use" |
| 外面能借什么可安装的第三方技能？ | 外部技能货架 API | `/api/extensions/external/search?q=` 分组结果，逐条 `/entry/:source/:slug` 看详情 |
| 目标仓自己已经做到哪一步？ | 目标仓 | 代码、manifest、README、在途变更 |

## 二、三个典型场景

1. **造一个新管理界面**（如带筛选的列表页）→ 先 `component`：在 `category=="component"` 里找
   `data-table` / `filter-bar` / `master-detail`，拿条目的 `schemaPath` + `guidePath` 去包里读
   schema 与 "When to use"；单组件不够再找 `pack` 里的整包装。
2. **造一个数据产品**（某行业的数据问答/看板）→ 先 `domain`：在 `category=="domain"` 里找最近的
   业务域，读 `canonical.brief`（问题陈述）、`domainAccess`（怎么进）、`provenance.updatedAt`
   （证据时效）；域内 `dossier.included` 的 packs/skills/mcp 就是起手材料。
3. **找现成能力**（别重复造）→ `pack` / `skill` / `mcp`：`pack` 看能不能整包装，`skill` 看单件，
   `mcp` 看有没有现成工具面（条目上的 `tools[]` + `endpoint`）。

## 三、每源一条可复制命令

```bash
# ① 目录总面（公开、免凭据）：先看计数与枚举，再按物种取条目
curl -s https://agent.finddatatech.cloud/catalog.json | jq '{count, categoryEnumVersion, counts}'
curl -s https://agent.finddatatech.cloud/catalog.json \
  | jq -r '.materials[] | select(.category=="component") | [.id, .schemaPath, .whenToUse] | @tsv'

# ② 组件索引与指南（包内相对路径；包不在本机 = 该源不可用，如实说）
jq -r '.components[] | [.id, .schemaPath, .guidePath] | @tsv' packages/facet-components/schemas/capability-index.json

# ③ 外部技能货架（需登录态；先探活，非 200 就如实说这条源不可用）
curl -s -o /dev/null -w '%{http_code}\n' "$FACET_BASE/api/extensions/external/search?q=pdf"

# ④ 目标仓现状
git -C "$TARGET_REPO" log --oneline -5 && ls "$TARGET_REPO"
```

## 四、读法纪律

- **先查后造**：动手写第一行代码前四源至少过一遍；proposal / 实施记录里写清「平台已有什么、我补什么」。
- **查无如实说**：条目不存在就写「平台没有 X，需新造或需外部安装」，不许把相近的包名当命中。
- **引用带来源**：写 `catalog.json#domain:serious-text`、`capability-index#data-table`，不写「平台好像有」。
- **provenance 有时效**：`provenance.updatedAt` 是源自己的 as-of（组件是包版本，域是 evidence 时间）；
  旧证据不隐藏，读者自判。
- **internal 不外推**：`entryKind=="internal"` 的能力轴与 internal 域不在公开面，别当公开入口用。
- 团队蓝图（产品要长什么样）的读法见 `tide-blueprint-map`；本技能只管「平台有什么可拼」。
