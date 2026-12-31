# Verification record — mobile-parity-aging-and-ledger

- date: 2026-12-31
- worktree: `/Users/chengsishi/finddata/mobile-wt-ledger`
- base: `013fb95c8a91035a5671c11dac38869e8c92f019`（branch `tide/mobile-ledger`）
- verdict: acceptance ALL PASS

## 1) 真实分类表（before / after）

- **before**（HEAD 版 classification）：53 条「计划中」状态对象全部缺 `since`；旧门 `evaluateParity` 既不校验 `since`，也没有老化候选——「计划中」躺多久门都绿（`parity-candidates.json` 恒 `count: 0`）。
- **after**（本轮）：53 条「计划中」状态对象全部补 `since: "2026-12-30"`（miniapp 27 + app 26），`已有`/`明确不做` 43 条未动，schema 仍为 `mobile-parity-classification/1`。
  - 命令：`node scripts/mobile-parity-gate.mjs --out evidence/mobile-audit/out`
  - 输出：`web page routes=48 miniapp pages=61 app routes=14 classified=48 unclassified=0 verdict=pass`
  - `evidence/mobile-audit/out/parity-candidates.json`：`schema=mobile-parity-candidates/1 count=0`
  - `evidence/mobile-audit/out/parity-report.json`：`verdict=pass`、`agedPlanned=0`、`counts.agedPlanned=0`
  - 阈值 14 天：`since=2026-12-30` 到 2026-12-31 只 1 天 < 14，所以真实分类表当前不产老化候选；到 2027-01-13 之后重新跑门，这 53 条会自然变成 `mobile-parity-aged-planned` 候选（verdict 仍 pass）。

## 2) 老化夹具（同一夹具，旧门 vs 新门）

命令：`node /tmp/parity-old/compare.mjs`（`git show HEAD:scripts/mobile-parity-gate.mjs` 的旧 `evaluateParity` 与本轮新版对照；`now=2026-12-31T06:00:00.000Z`）

| 夹具 | 旧门 ok/problems/candidates | 新门 ok/problems/agedPlanned/candidates |
|---|---|---|
| fresh since=2026-12-30 | ok=true problems=0 candidates=0 | ok=true problems=0 aged=0 candidates=0 |
| aged since=2026-11-21（40 天） | ok=true problems=0 candidates=0 | ok=true problems=0 aged=2 candidates=2（kind=mobile-parity-aged-planned） |
| missing since | ok=true problems=0 candidates=0 | ok=false problems=2 aged=0 candidates=1（kind=mobile-parity-drift） |

- aged 候选样例：`{"id":"mobile-parity-aged-planned-knowledge-miniapp","kind":"mobile-parity-aged-planned","webRoute":"/knowledge","client":"miniapp","ageDays":40}`
- missing-since 问题原文：`["/knowledge miniapp: 计划中 requires since (YYYY-MM-DD) — 老化候选的起始日期","/knowledge app: 计划中 requires since (YYYY-MM-DD) — 老化候选的起始日期"]`
- 关键结论：老化只产候选、`ok` 仍为 true（合法分类不因老化判红）；缺 `since` 才判红（`ok=false`）。

## 3) 单测

命令：`node --test scripts/test-mobile-parity-aging.mjs`

输出：`tests 11` / `pass 11` / `fail 0`（并打印 TAP 汇总 `# pass 11`，供 acceptance 正则消费；Node 26 默认 spec reporter 不再打印 TAP 行）

覆盖：`parseIsoDayMs`/`plannedAgeDays`/`resolvePlannedMaxAgeDays`（默认 14、显式参数优先、`MOBILE_PLANNED_MAX_AGE_DAYS` 覆盖、坏 env 回落 14）；新鲜「计划中」0 候选；老化「计划中」≥1 候选且点名路由与端（`/knowledge` × miniapp/app）；边界 14 天算老化、13 天不算；缺 `since` 判 problem（`ok=false`、条目 invalid、仍出 drift 候选）；非法日期 `2026-02-31` 判 problem；md/json 报告带 `agedPlanned` 与「老化计划中」清单；新鲜报告不出现老化清单。

## 4) 蓝图与随仓证据

- 命令：`node scripts/check-product-blueprint.mjs --strict product-blueprints/mobile-clients.yaml`
- 输出：`product-blueprints/mobile-clients.yaml: OK — 13 story(ies), version 20` ＋ `✔ strict 通过`
- `version: 20`；history 顶部新增 v20（r25 登录页生产缺口修复 + r27 两批生产实测 11/11 PASS ×2，`sourceCommit fb86327d63`；如实列出仍欠：真机截图、iOS/Android 安装包与商店截图、小程序审核截图、双端真机证据、老化候选未自动转 Tide 波次）
- `S-mobile-version-drift-gate` 新增 A3 钉住老化候选行为
- 随仓证据：`docs/verification/mobile-r27-rollout/{prod-ff04373,prod-38eb4f8}.{md,json}`（原样复制自 `evidence/mobile-audit/prod-rollout-r27-*`，不含 PNG 截图）；门报告抬头引用 `docs/verification/mobile-r27-rollout/`

## 5) 验收脚本

命令：`node openspec/changes/mobile-parity-aging-and-ledger/acceptance/mobile-parity-aging-and-ledger.mjs`

输出：

```
PASS 计划中 53 条均有 since
PASS 真实分类表 verdict=pass / 候选 0
PASS 老化夹具单测
PASS 蓝图 version/history/A3
PASS 两批 r27 md+json 随仓
mobile-parity-aging-and-ledger: ALL PASS
```

## 6) 受 gate 改动影响的既有单测（回归对照）

命令：`node --test test/mobile-back.test.mjs test/mobile-blueprints.test.mjs test/mobile-chat.test.mjs test/mobile-control-plane.test.mjs test/mobile-dark.test.mjs test/mobile-entries.test.mjs test/mobile-fleet.test.mjs test/mobile-inbox-decide.test.mjs test/mobile-offline.test.mjs test/mobile-page-state.test.mjs test/mobile-terms.test.mjs test/mobile-tide-board-paging.test.mjs test/mobile-tide-board.test.mjs`（全部 13 个 import `scripts/mobile-parity-gate.mjs` 的既有测试文件）

输出：`tests 183` / `pass 182` / `fail 1`。唯一失败是 `test/mobile-page-state.test.mjs` 的 `parity section: the live repo passes, and each side of the contract is really checked`（`/abilities/:abilityId 的页面源缺失（packages/core/src/shared/components/domain/AbilityDetailView.tsx）`）；把基线 `git archive HEAD` 解到干净副本后单跑同一文件同样失败（`tests 11 / pass 10 / fail 1`），属基线既有失败，与本次改动无关。
