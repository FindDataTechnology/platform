# 范式扫描：域解决方案收敛：每域一个通用智能体 + ability 上收（v1）

- 仓库：`/tmp/fpinv`　pack 数：73
- 判定分布：platform 20｜entry 10｜keep-asset 12｜needs-ability 21｜folded 10
- 违规：fail 6｜warn 8（P0 8，P4 2，P5 4）

| 域 | pack | 类别 | 岗位 | 能力引用 | 判定 |
|---|---|---|---|---|---|
| adopted | dev-review-team | cluster | 8 | — | platform |
| agriculture-traceability | agriculture-traceability-roles | facet | 3 | — | entry |
| blueprints | cross-border-ecom-policy | fleet | 3 | artifact-building@^1 | platform |
| blueprints | meta-industry-analyst | fleet | 3 | artifact-building@^1 | platform |
| blueprints | meta-optimizer | fleet | 2 | artifact-building@^1 | platform |
| blueprints | ontology-builder | fleet | 5 | — | platform |
| commitment | commitment-market-owner | commitment | 0 | artifact-building@^1 | keep-asset |
| commitment | commitment-market-seeker | commitment | 0 | artifact-building@^1 | keep-asset |
| commitment | commitment-protocol | commitment | 0 | — | keep-asset |
| commitment | liability-protocol | commitment | 0 | — | keep-asset |
| commitment | verdict-protocol | commitment | 0 | — | keep-asset |
| crossborder | compliance-triage-fleet | fleet | 3 | artifact-building@^1 | entry |
| crossborder | crossborder-recon-roles | facet | 3 | — | needs-ability |
| crossborder | crossborder-watch-roles | fleet | 4 | artifact-building@^1 | needs-ability |
| crossborder | industry-monitor-fleet | fleet | 3 | artifact-building@^1 | needs-ability |
| crossborder | logistics-watch-fleet | fleet | 3 | artifact-building@^1 | needs-ability |
| erp | erp-billing-fleet | fleet | 3 | erp-ledger-core@^1 | needs-ability |
| erp | erp-billing-fleet-roles | facet | 3 | erp-ledger-core@^1 | folded |
| erp | erp-credit-fleet | fleet | 3 | erp-ledger-core@^1 | needs-ability |
| erp | erp-credit-fleet-roles | facet | 3 | erp-ledger-core@^1 | folded |
| erp | erp-fact-intake-fleet | fleet | 3 | erp-ledger-core@^1 | needs-ability |
| erp | erp-fact-intake-fleet-roles | facet | 3 | erp-ledger-core@^1 | folded |
| erp | erp-invoice-fleet | fleet | 3 | erp-ledger-core@^1 | needs-ability |
| erp | erp-invoice-fleet-roles | facet | 3 | erp-ledger-core@^1 | folded |
| erp | erp-ledger-kernel-pack | facet | 0 | — | keep-asset |
| erp | erp-order-to-cash-fleet | fleet | 3 | erp-ledger-core@^1 | entry |
| erp | erp-order-to-cash-fleet-roles | facet | 3 | erp-ledger-core@^1 | folded |
| erp | erp-payables-fleet | fleet | 3 | erp-ledger-core@^1 | needs-ability |
| erp | erp-payables-fleet-roles | facet | 3 | erp-ledger-core@^1 | folded |
| erp | erp-posting-fleet | fleet | 3 | erp-ledger-core@^1 | needs-ability |
| erp | erp-posting-fleet-roles | facet | 3 | erp-ledger-core@^1 | folded |
| erp | erp-team-forge | fleet | 3 | — | needs-ability |
| erp | erp-team-forge-roles | facet | 3 | — | folded |
| erp | supply-chain-recon-roles | facet | 3 | — | needs-ability |
| erp | supply-chain-warehousing-fleet | fleet | 3 | — | needs-ability |
| facet | platform-ops-fleet | fleet | 3 | — | platform |
| flower | flower-industry-watch-fleet | fleet | 3 | artifact-building@^1 | entry |
| hotel | hotel-industry-watch-fleet | fleet | 3 | artifact-building@^1 | entry |
| hotel | hotel-night-audit-roles | facet | 4 | — | needs-ability |
| invest | invest-team-forge | fleet | 3 | — | needs-ability |
| invest | invest-team-forge-roles | facet | 3 | — | folded |
| invest | invest-team-grader | fleet | 2 | quant-compute-core@^1 | entry |
| invest | invest-team-grader-roles | fleet | 2 | quant-compute-core@^1 | folded |
| lex | esign-contract-fleet | fleet | 1 | — | needs-ability |
| lex | lex-marketing-fleet | fleet | 4 | artifact-building@^1 | entry |
| lex | lex-surface-orientation | guide | 0 | — | keep-asset |
| lex | statute-update-fleet | fleet | 3 | artifact-building@^1 | needs-ability |
| lex | zhengxin-watch-fleet | fleet | 3 | artifact-building@^1 | needs-ability |
| marketing | content-production-fleet | fleet | 0 | — | keep-asset |
| marketing | content-production-roles | facet | 7 | — | needs-ability |
| marketing | content-studio | marketing | 0 | — | keep-asset |
| marketing | official-site-content-fleet | fleet | 5 | artifact-building@^1 | entry |
| marketing | video-studio-fleet | fleet | 0 | — | keep-asset |
| marketing | video-studio-roles | facet | 7 | — | needs-ability |
| qicai | edu-watch-fleet | fleet | 0 | — | keep-asset |
| releases | store-inspect-trio | fleet | 3 | — | platform |
| restaurant | restaurant-dailyclose-roles | facet | 4 | — | needs-ability |
| restaurant | restaurant-industry-watch-fleet | fleet | 3 | artifact-building@^1 | entry |
| shared | fleet-board-contribution | fleet-shared | 0 | artifact-building@^1 | platform |
| shared | fleet-brief-report | fleet-shared | 0 | — | platform |
| shared | fleet-data-qa | fleet-shared | 0 | — | platform |
| shared | fleet-eval-sentinel | fleet-shared | 0 | artifact-building@^1 | platform |
| shared | fleet-intel-gather | fleet-shared | 0 | — | platform |
| shared | harness-constructor | fleet | 3 | — | platform |
| shared | infra-factory-fleet | fleet | 3 | — | platform |
| shared | meta-grader | fleet | 2 | — | platform |
| tide | tide-coding-fleet | fleet | 0 | — | keep-asset |
| tide | tide-coding-roles | facet | 7 | — | entry |
| wanxing | fleet-ops-fleet | fleet | 3 | — | platform |
| wanxing | wanxing-console | facet | 0 | — | platform |
| wire | corporate-financial-detail | wire | 0 | — | platform |
| wire | intel-sentinel-fleet | fleet | 4 | artifact-building@^1 | platform |
| wire | securities-industry-watch | wire | 0 | — | platform |

## 违规明细

- **P0** agriculture-traceability：域 'agriculture-traceability' 还没有目录决策（config/paradigm-directories/solution-pack-consolidation/agriculture-traceability.json），当前按评分临时取 agriculture-traceability-roles
- **P4** agriculture-traceability-roles：entry 未声明 abilityRefs（能力仍内嵌在包里）
- **P0** crossborder：域 'crossborder' 还没有目录决策（config/paradigm-directories/solution-pack-consolidation/crossborder.json），当前按评分临时取 compliance-triage-fleet
- **P5** crossborder：域 active 5 包（entry compliance-triage-fleet + 资产 0 + 待上收 4）超出配额 2
- **P5** erp：域 active 11 包（entry erp-order-to-cash-fleet + 资产 1 + 待上收 9）超出配额 2
- **P0** flower：域 'flower' 还没有目录决策（config/paradigm-directories/solution-pack-consolidation/flower.json），当前按评分临时取 flower-industry-watch-fleet
- **P0** hotel：域 'hotel' 还没有目录决策（config/paradigm-directories/solution-pack-consolidation/hotel.json），当前按评分临时取 hotel-industry-watch-fleet
- **P0** lex：域 'lex' 还没有目录决策（config/paradigm-directories/solution-pack-consolidation/lex.json），当前按评分临时取 lex-marketing-fleet
- **P5** lex：域 active 5 包（entry lex-marketing-fleet + 资产 1 + 待上收 3）超出配额 2
- **P0** marketing：域 'marketing' 还没有目录决策（config/paradigm-directories/solution-pack-consolidation/marketing.json），当前按评分临时取 official-site-content-fleet
- **P5** marketing：域 active 6 包（entry official-site-content-fleet + 资产 3 + 待上收 2）超出配额 2
- **P0** restaurant：域 'restaurant' 还没有目录决策（config/paradigm-directories/solution-pack-consolidation/restaurant.json），当前按评分临时取 restaurant-industry-watch-fleet
- **P0** tide：域 'tide' 还没有目录决策（config/paradigm-directories/solution-pack-consolidation/tide.json），当前按评分临时取 tide-coding-roles
- **P4** tide-coding-roles：entry 未声明 abilityRefs（能力仍内嵌在包里）
