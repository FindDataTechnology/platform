# Design: add-blueprint-gap-scan

## Context

- 蓝图覆盖缺口：16 个领域只有 4 个被 `product-blueprints/` 的 `uses.domains` 引用（复跑见下）。
- 载体式产出：`openspec/changes/add-domain-blueprints-lex/tasks.yaml:29,45,61` 认领 3 份
  领域蓝图；这是「一批四卡」手工载体，做完即止——memo §B4
  （`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md:40-44`）
  要求把「领域覆盖」纳入 drive 常规轮，使下一批提案自动出现。
- drive 现状：`scripts/tide-drive.mjs` 只读台账（`sql()` + `ledgerRow`，`:74-108`），
  对蓝图/领域零读取（缺席证明见 proposal）。台账事件两条通道：`task_events`（task_id
  硬外键到 task_ledger，见 `lib/wave-ledger.js:127-135`）与 `wave_events`
  （`lib/wave-ledger.js:131` 建表，wave 级事件专用，无外键）。
- proposer persona 已把 `drive.proposal_suggestions` 声明为提案岗的输入
  （`.facet/pack/tide-coding-roles/tide-proposer/system-prompt.md:3`），但仓内无生产者。

## 复跑（2026-12-13，本 worktree @ 444987dd5）

```bash
node -e 'const fs=require("fs");const d=require("./web/public/domains.json");const doms=(Array.isArray(d)?d:d.domains).map(x=>x.id);const covered=new Set();for(const f of fs.readdirSync("product-blueprints").filter(f=>f.endsWith(".yaml"))){const t=fs.readFileSync("product-blueprints/"+f,"utf8");const m=t.match(/^uses:\n(?:[ \t]+.*\n)*/m);const dm=(m?m[0]:"").match(/domains:\n((?:[ \t]+-[ \t]+\S+\n)+)/);if(dm)for(const l of dm[1].trim().split("\n"))covered.add(l.replace(/^[ \t]*-[ \t]*/,"").trim());}console.log("covered",[...covered].filter(x=>doms.includes(x)).length,"/",doms.length);console.log("MISSING:",doms.filter(x=>!covered.has(x)).join(", "))'
```

真实输出：

```
covered 4 / 16
MISSING: data-ontology, serious-social, bench, investment-research, securities-trading, gov-politics, marketing, education, video-creation, wanxing, erp, ecommerce
```

## Goals / Non-Goals

**Goals**

- 每轮 drive 产出「未覆盖且未被在途认领」的领域建议清单，落 `wave_events`
  （kind=`drive.proposal_suggestions`），供提案岗回合消费。
- 决策逻辑纯函数化，`node --test` 可直接覆盖；同名清单幂等不重复写。

**Non-Goals**

- 不自动生成 change skeleton（提案岗的写面；drive 只产建议事件）。
- 不改任何既有蓝图的 story / 内容（删改 story 单独立 change 由主人审）。
- 不新增事件表 / 数据库表；不改变派发决策。
- 不扫描 `openspec/changes/archive/` 的认领（归档＝已交付，覆盖由蓝图文件本身体现）。

## Decisions

**D1：纯函数 `blueprintGapScan({ domains, blueprints, claimedDomains })` 放新文件
`scripts/lib/blueprint-gap-scan.mjs`。**
输入 `domains: string[]`（domains.json 的 id）、`blueprints: [{ uses?: { domains?: string[] } }]`、
`claimedDomains: string[]`；输出 `{ gaps, covered, claimed }`，gaps 保序（domains 原序）。
理由：`scripts/tide-drive.mjs` 顶层是 CLI 脚本（启动即读 argv/env、`main()` 跑 sqlite），
纯逻辑留在里面测试会踩进程副作用——与 `add-ci-flake-rerun` D1 同款约束（先例
`openspec/changes/add-ci-flake-rerun/design.md` D1）。

**D2：认领用蓝图文件名→领域 id 的载体约定。**
`claimedDomainsFromPlans({ plans })` 从每个 plan 的 `files[]` 抽
`product-blueprints/<id>.yaml` 的 `<id>`。`add-domain-blueprints-lex` 的命名即领域 id，
现约定成立；文件名≠领域 id 的存量（career.yaml→commitment-market）不受影响——它已被
`uses.domains` 覆盖。代码注释记 `shortcut: 认领=文件 basename，载体约定；蓝图开始用
非领域名落盘时升级`。

**D3：事件落 `wave_events`，wave_id=`drive`，幂等。**
`task_events` 的 task_id 是硬外键（`lib/wave-ledger.js:127-135` 注释：wave 级行会
`FOREIGN KEY constraint failed`），所以建议清单必须落 `wave_events`
（kind=`drive.proposal_suggestions`，detail=`{"gaps":[...],"covered":[...],"claimed":[...]}`）。
写入前读最新一条同 kind 行：`gaps` 数组逐项相等则跳过——每轮 drive（默认 4 分钟）不刷屏。

**D4：drive 每轮扫一次，失败不阻断派发。**
`main()` 里在 plan 之后调用，任何异常（缺 domains.json、yaml 读失败）只打警告、
不改变本轮派发；与 `tide-inspect` 的 best-effort 风格一致（`scripts/tide-drive.mjs:292-297`）。
`--dry-run` 只打印不写事件。

## Risks

| Risk | Mitigation |
|------|------------|
| 每轮重复建议同一批领域 | D3 幂等：与上一条同 kind 事件比较 gaps |
| 建议在途已认领的领域 | D2 认领排除；负向对照测试覆盖 |
| 蓝图 yaml 解析失败误报缺口 | 解析失败的文件跳过并打印警告（不把「读不到」当「没覆盖」静默处理——打印点名文件） |
| drive 每轮多扫 17 个小文件 | 只读、毫秒级；失败 best-effort 不影响派发 |

## Migration

无迁移：新增文件 + drive 接线一行。首轮运行会对现存 12 个缺口写一条事件，提案岗下一次
回合即可消费；无存量数据改写，无 schema 变更。
