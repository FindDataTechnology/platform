---
story: none
story_exempt_reason: "蓝图缺口扫描进 drive 常规轮——提案产线机制面，产品故事由 tide 蓝图另行承接"
---
# Proposal: add-blueprint-gap-scan

## Why（数据）

- **缺口真实存在（2026-12-13 复跑，基线 444987dd503bd3bfa945b7b2234c8c3397cca550）**：
  `web/public/domains.json` 登记 16 个领域；`product-blueprints/*.yaml` 的 `uses.domains`
  只覆盖 4 个（career.yaml→`commitment-market`、serious-text.yaml→`serious-text`、
  tide-dashboard.yaml→`facet`、yizuo.yaml→`yizuo-platform`；ops.yaml / tide.yaml /
  facet-core.yaml 无 `uses.domains` 段）。未覆盖 12 个：
  `data-ontology, serious-social, bench, investment-research, securities-trading,
  gov-politics, marketing, education, video-creation, wanxing, erp, ecommerce`。
  复跑命令与真实输出见 design.md「复跑」。
- **当前靠一次性载体**：`openspec/changes/add-domain-blueprints-lex/tasks.yaml:29,45,61`
  认领了 `product-blueprints/{data-ontology,serious-social,bench}.yaml` 三份；
  载体四卡做完后没有任何机制把下一批立出来（memo §B4：
  `openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md:40-44`
  「carrier 卡做完后没有机制自动立下一批（serious-social 之后还有 7 个）」）。
- **drive 无此扫描（缺席证明）**：`scripts/tide-drive.mjs` 全文对 `domains|blueprint`
  仅 3 处命中（`:157,:186,:308`），全是讲 `add-domain-blueprints-lex` ignite 历史的注释，
  没有任何读 `domains.json` 或 `product-blueprints/` 的代码；
  `git grep -n "proposal_suggestions" -- scripts/` 零命中——建议清单事件契约只被
  proposer persona 引用（`.facet/pack/tide-coding-roles/tide-proposer/system-prompt.md:3`），
  没有生产者。

## What Changes

1. **纯函数 `blueprintGapScan({ domains, blueprints, claimedDomains })`**（新文件
   `scripts/lib/blueprint-gap-scan.mjs`，无副作用）：返回「domains.json 有 且
   product-blueprints 的 `uses.domains` 未覆盖 且 无在途 change 认领」的领域 id 列表。
2. **认领排除**：`claimedDomainsFromPlans({ plans })` 扫 `openspec/changes/*/tasks.yaml`
   （不含 `archive/`）的 `files[]` 里 `product-blueprints/<domain>.yaml` 形态，把在途
   载体已认领的领域从建议清单剔除——否则每轮重复建议正在做的领域。
3. **drive 常规轮落事件**：`tide drive` 每轮调该函数；清单非空且与上一条
   `drive.proposal_suggestions` 不同才写一行 `wave_events`（wave_id=`drive`；
   `task_events` 的 task_id 有硬外键，wave 级事件必须落 `wave_events`——
   `lib/wave-ledger.js:127-135` 注释原文），并打印人类行；同上一条相同则幂等不写。
4. **不自动开 change**：B4 修法括号内取保守选项——只产「建议清单事件」，自动生成
   change skeleton 由提案岗回合消费事件完成；drive 不替提案岗写文档。

## Impact

- 代码面：`scripts/lib/blueprint-gap-scan.mjs`（新）、`scripts/test-blueprint-gap-scan.mjs`
  （新）、`scripts/tide-drive.mjs`（接线：main() 每轮一次只读扫盘）。
- 状态面：复用 `wave_events` 表，无 schema 变更、无新事件表。
- 行为面：drive 多一次只读扫盘（1 份 domains.json + 8 份蓝图 yaml + 在途 tasks.yaml），
  派发决策零变化。
- 基线：远端 main=`444987dd503bd3bfa945b7b2234c8c3397cca550`。

## 判据

- `node --test scripts/test-blueprint-gap-scan.mjs` rc=0，覆盖正例与三个负向对照：
  全领域已覆盖 → 空清单；全部被在途认领 → 空清单；归档目录下的认领不算认领。
- `npx openspec validate add-blueprint-gap-scan --strict` rc=0。
