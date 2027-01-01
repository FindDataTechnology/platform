# 范式迁移机：域解决方案收敛（solution-pack-consolidation@1）

日期：2027-01-01　工作树：`feat/ability-layering-20270101`

## 一、为什么做成"范式机"而不是逐包手改

用户的原话是：每个领域应该有一个比较通用的智能体，能力收回到 Ability 层，由智能体执行时选挂或用户配长期挂载，而不是在一个域里留几百个 pack。这类改动有三个特征：

1. **横跨很多地方**：73 个 pack / 19 个目录 / 21 个域标签，手改必然漏、必然不一致。
2. **需要统一判定**：同一个问题是"折叠"、"上收成 ability"还是"保留"，判定口径必须只有一份，否则两条工作线会得出两个结论。
3. **系统 24 小时在迭代**：临时方案第二天就失效，必须有一条"谁新增谁被拦"的机制，而不是一次性清理。

所以做成四件套：**定义（目标形态）+ 判定（纯函数）+ 迁移（可机械执行的部分）+ 闸（棘轮）**，判定权下放到每域一个目录文件，闸统一裁决。

## 二、机制

| 件 | 落点 | 说明 |
|---|---|---|
| 范式定义 | `config/paradigms/solution-pack-consolidation.json` | 目标形态、域清单（business/platform）、P0–P5 规则、每域 active 配额=2、波次划分 |
| 判定 | `scripts/paradigm-migrate.mjs` 的 `judge()` | 纯函数：一个 pack 的结论不依赖处理顺序，可复现、可并行、可复核 |
| 判定权 | `config/paradigm-directories/<范式>/<域>.json` | **一路会话认领一个文件**，互不改写；目录在时以目录为权威，不在时按评分给临时结论并报 P0 警告 |
| 迁移 | `apply`（折叠标记，幂等改值）、`fix`（abilityRefs 归一） | 只做可机械判定的改动；需要定调的（能力怎么上收）判成 `needs-ability`，脚本不动 |
| 闸 | `lint`（P0–P5 + 棘轮基线）、`verify`（内核 `validatePackManifest`） | `scripts/paradigm-gate.sh` 是本机定期入口；`.github/workflows/paradigm-conformance.yml` 跑 self-test + 夹具端到端 |
| 派活 | `plan --wave wave1` | 按域切波次，每域一路，附隔离约束与验收命令；波内不同时改同一域目录 |

判定结果（真数据，73 包）：

```
platform 20｜entry 10｜keep-asset 12｜needs-ability 21｜folded 10
```

逐包明细与违规清单见 `paradigm-scan-solution-pack-consolidation-2027-01-01.md`。

## 三、本轮真实改动（fleet-packs）

| 提交 | 内容 | 证据 |
|---|---|---|
| `54cd7dd` | 折叠 10 个 `X-roles` 双胞胎（erp 8 对 + invest 2 对），标 `supersededBy` + `paradigm`；abilityRefs 由 `"id@^1"` 拼接串归一为 `{id, range}` | 73 包全量校验 preErrors 35 → postErrors 5 |
| `b8865ef` | 折叠目标改为域 entry：erp 8 个 roles 包统一指向 `erp-order-to-cash-fleet`（由域目录决策驱动，不是脚本自由发挥） | `scan` P2 = 10 → 0 |

**关键发现**：仓库里 34 个包的 `abilityRefs` 用的是 `"erp-ledger-core@^1"` 这种拼接串，内核 `validatePackManifest` 判 `ABILITY_REF_INVALID` —— 也就是说上一轮"声明了引用"在安装面根本过不去，属于「字段在≠通过」。这条现在被 `fix` 与 `verify` 兜住：形状不合格的引用会被归一，闸也会如实报数。

## 四、没做完的（如实）

| 项 | 数量 | 为什么不自动做 |
|---|---|---|
| P0 未决策的域 | 8（marketing / tide / lex / crossborder / hotel / restaurant / agriculture-traceability / commitment 等） | entry 是产品判断，不是脚本能推的；已排进波次，由每域一路会话给决策 + 证据 |
| P4 entry 无 abilityRefs | 2（`agriculture-traceability-roles`、`tide-coding-roles`） | 要先有对应 ability 承接其内嵌 skills |
| P5 超配额 | 4（erp 11、crossborder 5、lex 5、marketing 6） | 每个都是"把第二方案上收成 ability"的活，等对应域的能力建设 |
| `commitment/*` version 非 semver | 5 | 版本标签语义是产品决定（整数 3 vs "3.0.0"），脚本不替人改 |
| `fleet-forging` / `warehouse-count` ability | 2 | erp/invest 域待上收的两个共同去处，需按 ability 契约正式建并发布 |

棘轮基线 `config/paradigm-baselines/solution-pack-consolidation.json` 记录的是 P0 8 / P4 2 / P5 4；**新增任何一条都会让闸非零退出**，历史欠账放行。这样 24 小时迭代里不会再长出新债。

## 五、怎么复核

```bash
# 判定逻辑（10 个判定用例 + 格式保持用例，离线）
node scripts/paradigm-migrate.mjs self-test

# 真仓库：拉最新 main → scan → 棘轮闸 → 字段级校验
bash scripts/paradigm-gate.sh

# 波次派活（每域一路，带隔离约束与验收命令）
node scripts/paradigm-migrate.mjs plan --packs /tmp/fpinv \
  --definition config/paradigms/solution-pack-consolidation.json --wave wave1 --capacity 4

# 只处理某一域（dry-run 默认；--write 才落盘）
node scripts/paradigm-migrate.mjs apply --packs /tmp/fpinv \
  --definition config/paradigms/solution-pack-consolidation.json --write --validator lib/pack-manifest.js
```
