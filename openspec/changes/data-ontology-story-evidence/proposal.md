---
stories: [us-ont-domain-inventory, us-ont-entity-keys, us-ont-agent-batch, us-ont-quickstart-demo]
---

# Proposal: data-ontology-story-evidence — 数据本体 4 条 ready 故事的首个证据闭环

## Why（2026-12-16 战略目标盘点）

data-ontology 蓝图 16 条 stories 全部 **links.changes 为空**：意图、验收都在，
无人承接、无场景证据声明 —— 317 条故事 verified=1 的直接缩影。四条 ready 故事
（按域浏览/主键声明/agent 批量读/quickstart）的验收对象都指向 law-bench MCP 的
domain_list / domain_units 与 web/public/domains.json 的既有条目，**验收对象已经
存在**，缺的只是：

1. `links.changes` 挂接（story → 承载 change）；
2. `acceptance.yaml` 场景声明（story.scenario → 可执行命令与期望）；
3. 判词链把 dotted 证据写回（lane 路径树读法已在 5aaaa0ed3 修好）。

## What Changes

- 本 change 的 `acceptance.yaml` 为 4 条故事逐场景声明判据（真实命令 + 期望）：
  域清单/实体声明走 domains.json 的机器可读断言；MCP 面走域名内的 401 门断言
  （匿名必 401 已实测）与在册条目断言（market-catalog.json 的 law-bench 条目）。
  票据 spec: `specs/data-ontology-evidence/spec.md`。
- 蓝图 `product-blueprints/data-ontology.yaml` 增 `links.changes`:
  us-ont-domain-inventory / us-ont-entity-keys / us-ont-agent-batch /
  us-ont-quickstart-demo → `data-ontology-story-evidence`（其余 12 条 draft 不动）。
- 判据落地后由 tide 判词链产 dotted 证据，故事板首次向 verified 移动。

## 不做

- 不新增 law-bench 工具、不改 domains.json 的既有条目值（验收对象既有即证据）。
- 其余 12 条 draft 故事不在本 change 内（需要各自领域方案展开后再挂）。
