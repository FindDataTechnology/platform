# 范式收敛收口证据（solution-pack-consolidation@1，2027-01-02）

## 结果

- fleet-packs 73 个包：`platform=20`、`entry=10`、`keep-asset=9`、`folded=34`、`needs-ability=0`。
- 违规：`P0=0`、`P2=0`、`P3=0`、`P4=0`、`P5=0`（strict 零违规）。
- 12 个业务域全部有目录决策；`erp` / `invest` 既有目录补齐，`marketing` / `tide` / `lex` / `crossborder` / `hotel` / `restaurant` / `commitment` / `agriculture-traceability` / `flower` / `qicai` 新增目录。
- 新增两个缺口能力：`abilities/fleet-forging/ability.json`（fleet-architect + actions，4 个构造纪律技能）、`abilities/warehouse-count/ability.json`（fd-info 4 件工具）；均通过 kernel `validateAbilityManifest` 与 `validateAbilityComposition`，测试 `abilities/paradigm-abilities.test.mjs` 2/2 通过。
- 注册表↔fleet-packs 同步：新增只读检查 `scripts/paradigm-ref-check.mjs`，接入 `scripts/paradigm-gate.sh`；报告 `docs/ability-portfolio/paradigm-ref-sync-2027-01-02.json`：86 个 manifest、8 个被引用 ability、79 个已知 ability、unknown=0。
- 字段校验：`node scripts/paradigm-migrate.mjs verify` 73 包 checked=73、bad=0；`commitment` 5 个非 semver `version:"2"` 已收敛为 `"2.0.0"`。
- 闸进入 strict：`config/paradigm-baselines/solution-pack-consolidation.json` 清零为 `byRule={}`；`scripts/paradigm-gate.sh` 改为 `lint` 不带 `--baseline`。

## 域决策索引

| 域 | entry | 折叠数 | 资产数 | 结果 |
|---|---|---|---|---|
| erp | `erp-order-to-cash-fleet` | 17 | 1 | active=2 |
| invest | `invest-team-grader` | 3 | 0 | active=1 |
| marketing | `official-site-content-fleet` | 4 | 1 | active=2 |
| tide | `tide-coding-roles` | 1 | 0 | active=1 |
| lex | `lex-marketing-fleet` | 3 | 1 | active=2 |
| crossborder | `compliance-triage-fleet` | 4 | 0 | active=1 |
| hotel | `hotel-industry-watch-fleet` | 1 | 0 | active=1 |
| restaurant | `restaurant-industry-watch-fleet` | 1 | 0 | active=1 |
| commitment | —（协议资产域） | 0 | 5 | active=5（无候选 entry，不受 quota 判定） |
| agriculture-traceability | `agriculture-traceability-roles` | 0 | 0 | active=1 |
| flower | `flower-industry-watch-fleet` | 0 | 0 | active=1 |
| qicai | —（观察资产域） | 0 | 1 | active=1 |

## 未闭合（如实记录）

- `fleet-forging@1.0.0` 与 `warehouse-count@1.0.0` 已落 repo、通过本机 runtime `/api/abilities/validate` 校验，但尚未发布到线上注册表（本机 publish 接口拒绝无管理员会话的写入，线上 `facet.finddatatech.cloud` 当前 502）。发布后按 `scripts/paradigm-ref-check.mjs` 复核即可。
- `commitment` / `qicai` 是资产域，按范式定义不设 entry（`candidates=0` 时无 P0/P5 判定），保留 assets。
- 平台域（shared/blueprints/wire）按范式定义不做域收敛；`shared/harness-constructor` 已补 `fleet-forging@^1` 声明，其余平台资产维持原状。
