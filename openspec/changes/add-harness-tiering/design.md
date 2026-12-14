# Design: add-harness-tiering

## Context

- 现状路由只有两种：卡上声明 `harness:`（`server/tide-task-plan.js:81`，
  `scripts/tide-run-backlog.mjs:2726` 读取），或整批继承 run 级 `--harness`
  （`scripts/tide-drive.mjs:127 harnessForRound`：doubao 近 1h ≥28 且 claude 活跃 <6 才改道）。
- 声明是例外：69 张 implement 卡里 10 张声明（均 claude），其余 59 张随批。
- doubao 上限 30 new/h（`lib/wave-ledger.js:1162` 注释），claude 无小时上限；
  死线 doubao 20min / claude 40min（`scripts/tide-run-backlog.mjs:2764`）。
- memo §B7 指定预估来源 = 卡 acceptance 条数 + 白名单文件数。

## 复跑（2026-12-13，本 worktree @ 444987dd5）

```bash
# 24h 窗口与逐小时分布（doubao 上限 30/h）
node -e '
const Database=require("better-sqlite3");const db=new Database(process.env.HOME+"/.facet/tide.db",{readonly:true});
const now=Date.now();const rows=db.prepare("SELECT agent,opened_at FROM session_budget WHERE opened_at>?").all(now-86400000);
const b={};for(const r of rows){const h=Math.floor((now-r.opened_at)/3600000);b[h]=b[h]||{};b[h][r.agent]=(b[h][r.agent]||0)+1;}
const d=Object.values(b).reduce((s,x)=>s+(x.doubao||0),0),c=Object.values(b).reduce((s,x)=>s+(x.claude||0),0);
console.log("doubao",d,"claude",c,"share",(100*c/(d+c)).toFixed(1)+"%","hours>=28:",Object.values(b).filter(x=>(x.doubao||0)>=28).length+"/"+Object.keys(b).length);'
```

真实输出：

```
doubao 511 claude 281 share 35.5% hours>=28: 7/24
```

```bash
# 函数级分布：声明优先，否则 acc>=3||files>=4 -> claude
node -e '
const fs=require("fs"),path=require("path");const base="openspec/changes";let impl=[];
for(const d of fs.readdirSync(base)){const p=path.join(base,d,"tasks.yaml");if(!fs.existsSync(p))continue;
const t=fs.readFileSync(p,"utf8");for(const b of t.split(/\n(?=  - id: )/).filter(b=>/^  - id: /m.test(b))){
if(!/kind: implement/.test(b))continue;
const a=(b.match(/^\s+acceptance:/m)?b.split("acceptance:")[1].split(/\n  - id: |\n  [a-z_]+:/)[0].match(/^\s+- id: /gm)||[]:[]).length;
const fp=b.split(/\n    files:/)[1];let f=0;if(fp){f=(fp.split(/\n    [a-z_]+:/)[0].match(/^\s+- /gm)||[]).length;}
const h=(b.match(/harness: (\w+)/)||[])[1]||null;impl.push({a,f,h});}}
const tier=r=>r.h?r.h:(r.a>=3||r.f>=4?"claude":"doubao");
const dist={};for(const r of impl){const t=tier(r);dist[t]=(dist[t]||0)+1;}
console.log("cards",impl.length,"dist",JSON.stringify(dist));'
```

真实输出：

```
cards 69 dist {"doubao":44,"claude":25}
```

（25 张 claude = 10 张声明 + 15 张按阈值；保守阈值下 claude 份额 36.2%，与当前
观测份额 35.5% 同量级——分层把「偶发溢出」换成「确定性定向」。）

## Goals / Non-Goals

**Goals**

- 未声明卡按体量确定性分层；声明永远赢；纯函数可 `node --test` 覆盖。
- 预算与死线跟随卡实际生效 harness，统计不失真。
- 决策可审计：drive 日志逐卡打印 `acc/files -> harness(declared|tiered)`。

**Non-Goals**

- 不改 `harnessForRound` 的溢出路由（窗口饱和 + claude 空闲仍改道）。
- 不引入成本上限或动态学习；不自动发现新 harness。
- 不改 `tasks.yaml` 校验（声明字段已存在）；不迁移历史预算行。

## Decisions

**D1：纯函数 `tierHarnessForCard({ acceptance, files, declared })` 放新文件
`scripts/lib/harness-tiering.mjs`。**
返回 `{ harness, via }`，`via ∈ {"declared","tiered"}`。规则：`declared` 非空原样返回
（`via=declared`）；否则 `acceptance.length>=3 || files.length>=4` → `claude`；否则 `doubao`。
理由：`scripts/tide-run-backlog.mjs` 顶层是 CLI（启动即读 argv/env、开 sqlite），
纯逻辑留在里面测试踩副作用——与 `add-blueprint-gap-scan` D1、`add-worktree-lifecycle` D1 同款。

**D2：阈值取保守侧（≥3 条 acceptance 或 ≥4 个白名单文件）。**
实测三档：≥3/≥4 → 25 张 claude（36.2%）；≥2/≥4 → 36 张（52%）；≥2/≥3 → 42 张（61%）。
后两档把 doubao 产能打到富余、claude 成本失控，且与当前观测份额（35.5%）背离；
首版取 25 张，若一周后 doubao 窗口仍 ≥28/h 再在 spec 层调阈值（本 change 的 spec
把阈值写成可修改的 Requirement，调阈值另立 change）。

**D3：声明永远赢，run 级只做兜底。**
卡上 `harness:` 非空 ⇒ 用声明（含「小卡声明 claude」与「大卡声明 doubao」两向）；
未声明 ⇒ 按 D1 分层；`tierHarnessForCard` 两者都缺（空卡）⇒ `doubao`。
run 级 `--harness` 不再覆盖未声明卡的 tier 结果，但仍决定 `steward`/`rework` 等
非计划卡、以及作为 drive 日志的「run 基线」。

**D4：预算归因与死线跟随卡生效 harness。**
`scripts/tide-run-backlog.mjs`：`admitSession({agent})` 与 `turnDeadlineMs` 的 fallback
改用该卡 `tierHarnessForCard` 的结果（声明或分层），不再用 run 级 `resolvedHarnessName`。
这是租户级统计口径变更（doubao 小时窗计数将只数真跑 doubao 的卡），有意为之：
否则分层后 `session_budget` 的 per-harness 上限统计与真实用量背离，超限闸失真。

**D5：drive 日志逐卡可见。**
`scripts/tide-drive.mjs` 在每轮打印 planned 卡片时的行尾追加 `harness=<x>(<via>)`；
纯日志，不改变派发决策（决策在 `tide-run-backlog.mjs` 侧）。

## Risks

| Risk | Mitigation |
|------|------------|
| 分层把 claude 打满（贵） | 保守阈值 25/69；调阈值走 spec 变更；`harnessForRound` 溢出路由仍可改道 |
| 历史预算统计口径断裂 | D4 有意变更，spec 写明；历史行不迁移，读面按时间窗区分 |
| 声明的 doubao 大卡仍撞 20min 死线 | 声明优先是硬规则（作者判断 > 启发式）；spec 的 Scenario 钉住 |
| 空卡/坏数据判错 | D1 空卡兜底 doubao；测试有单卡空数组用例 |

## Migration

无迁移：新增纯函数 + 三个接线点。首轮 drive 日志即可见每张卡的 tier 与来源；
`session_budget.agent` 从下轮起按卡记录（历史行保持原值，不重写）。
