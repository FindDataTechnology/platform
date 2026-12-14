# 2026-12-06 取证：承诺市场方案与领域闸基线

本文件是 `onboard-commitment-market-solution` 的现状证据，不是提案要求。所有读数均于 2026-12-06 取得。

## 1. 市场与套装（匿名读）

`GET https://facet.finddatatech.cloud/api/packs?page=1&pageSize=100&locale=zh-CN` 返回 160 个套装。与本方案直接相关的五个均 200 且名字对：

| 套装 | id | 角色 |
|---|---|---|
| 承诺市场 · 需求方 | `sZCzVC4Jg6NOdg5JfdPFdQ` | 立契/审契（required） |
| 承诺市场 · 供给方 | `kt_Fa1cmqBpZ0hOtmR9SMQ` | 竞契/试作/履约履历（required） |
| 承诺协议 | `XrcoYAtPtP_oRWNkQmFBzg` | 共用协议（optional） |
| 裁决协议 | `8jXkCpwFe6dIZctAlpBaLQ` | 共用协议（optional） |
| 责任协议 | `1pY6RBfVPGHpE_Q2QlNmPQ` | 共用协议（optional） |

供给方 manifest 声明 6 个 MCP server：`fd-find-data-business-mcp`、`fd-legal-search-mcp`、`fd-info`、`wire-build-mcp`、`fd-commitment-registry`、`capability-catalog`。需求方声明 5 个（无 `fd-info`）。

## 2. 真实账本种子（`fd-commitment-registry`，集群内 MCP）

经 `kubectl --context cheap -n fd-prod port-forward svc/fd-commitment-registry 18330:8330` 与 `MCP_BEARER_TOKEN` 调用。

`get_commitment("cm-seed20261206")`：

```json
{
  "id": "cm-seed20261206",
  "deliver": ["一份周报草稿"],
  "refuse": ["不写生产", "不对外发布", "不代做决策"],
  "criteria": [{"criterion": "weekly-report-seed20261206", "version": 1, "kind": "report-landed"}],
  "criteriaVersion": "{\"weekly-report-seed20261206\": 1}",
  "executorKind": "human-with-agents",
  "liability": {},
  "atRisk": 50.0,
  "deadline": "2027-06-30T00:00:00Z",
  "createdAt": "2026-12-05T17:04:50+00:00"
}
```

`get_verdict("v-seed20261206")`：

```json
{
  "id": "v-seed20261206",
  "commitmentId": "cm-seed20261206",
  "state": "pass",
  "criterionVersions": {"weekly-report-seed20261206": 1},
  "upstreamVersions": {"fd-info": "2026-12-06"},
  "evidence": [{"rerun": "python3 fleet-packs/commitment/tools/verdict_stale_reader.py"}],
  "missing": [],
  "verdictBy": "bootstrap-judge",
  "decidedAt": "2026-12-05T17:04:51+00:00",
  "expiresAt": "2027-06-30T00:00:00Z",
  "stale": true,
  "staleReasons": ["criterion_bumped(weekly-report-seed20261206:1->2)"]
}
```

这就是首试样例：**曾通过，但因判据从 v1 升到 v2 已标陈旧，不能当现行凭证**。页面必须显示 `stale` 与 `staleReasons`，不能把 `state=pass` 单独渲染成绿色。

## 3. 链探针现状

`fd-infra-deploy/tools/chain-probes.json` 第 32 条：

- line：承诺市场（求职/招聘·板块）
- chain：承诺立契 → 派发 → 判据求值 → 裁决入账 → 陈旧扫描 → 履历重跑
- probe：`fleet-packs/commitment/tools/verdict_stale_reader.py`
- reader：CronJob `commitment-verdict-stale-scan`，`40 7 * * *`，namespace `fd-prod`
- state：`electrified`
- 2026-12-06 实测四态：无令牌 rc=2 / 无陈旧 rc=0 / 判据升版后 rc=1 点名 `criterion_bumped`

## 4. 领域闸基线（2026-12-06，`fd-infra-deploy/tools/`）

```
$ python3 check_domain_catalog.py
· 证据过期（软）: serious-text: demo.sample.as_of=2026-09-09 已 87 天（窗 30）
· 证据过期（软）: serious-text: demo.expected.as_of=2026-09-09 已 87 天（窗 30）
✗ 目录多出账本外的领域: education
1 处不一致
rc=1

$ python3 check_demo_channels.py
✓ 通道证据一致（14 个 demo 域）
rc=0

$ python3 check_domain_backing.py
✓ 背书可解析（11 个领域有套装/角色背书；市场 160 个名字）
rc=0
```

`education` 在目录与档案中，但不在 `domain-demo-readiness.json`；这是本 change 的前置红项。新增第二个领域前必须先把它修绿，否则无法区分「新领域导致的红」与「旧漂移」。

## 5. 雇主三工具的生产读数（归档 change 实测，供探针复用）

- `ia35_company_search(credit_code=91440300708461136T)` → 深圳市腾讯计算机系统有限公司，3.36s。
- `wenshu_search("华为技术有限公司劳动争议")`（无空格）→ count=3，4.82s。
- `wenshu_search("华为技术有限公司 劳动争议")`（带空格）→ count=0，10.16s（假零命中反例）。
- `province_wage_read(北京市, 2024, urban_unit)` → 224,608 元，2.60s。

探针应把「带空格 → 0」作为反例；若它不再为 0，说明工具行为变了，技能里的假零命中警告需要复核，探针应判红而不是静默通过。
