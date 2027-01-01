# 金融/ERP 域：pack → Ability 分层试点（第一个真实迁移）

> 对应 openspec change：`openspec/changes/ability-layering-finance-erp-pilot`；
> 对应蓝图故事：`product-blueprints/ability-layer.yaml` v10 → `us-ability-layering-finance-erp-pilot`（draft）。
> 证据快照：`tests/fixtures/pack-ability-layering/fleet-erp-2027-01-01.json`（19 条，含 provenance）。

## 1. 这一轮到底改了什么（真改动，非演示）

| 动作 | 对象 | 结果 |
|---|---|---|
| 方案包声明能力引用 | `fleet-packs/erp/erp-order-to-cash-fleet/manifest.json` | 新增 `abilityRefs: ["erp-ledger-core@^1"]`；仓库校验器 `validatePackManifest` 返回 `errors: []`；已 push：`fleet-packs@71c42d2` |
| 能力侧承接 | 注册表 `erp-ledger-core@1.0.0` | 已存在（owner `finddata/erp`，来自 `domains.json` 的 erp 域声明），无需重发 |
| 清理我自己造的重复能力 | 注册表 `erp-ledger@1.0.0` | 试点开头我误发了一个与 `erp-ledger-core` 同义的能力；已 `lifecycle deprecated --replaced-by erp-ledger-core@1.0.0`，relationId `dac01222-b4a4-4d29-a61a-4fe90ad53a22`，两个 id 不再同时可用 |

分层闸判定（离线快照 + 能力目录瘦身版）：

- ERP 域 **19 个 pack**：`solution 18 / ability 1`；
- 迁移前 R1（方案未声明 `abilityRefs`）**18 条**，迁移后 **17 条**——`ERP 订单到收款团队` 从红转绿（`--expect-clean` 验证零违规），其余 17 个编排型包仍红着；
- 全注册表侧不变（49 pack / R1 15），因为 fleet-packs 的 manifest 不会自动同步到注册表 pack——**线上那 15 条要另外走发布通道**。

## 2. 一个必须先说的代码事实（决定了迁移顺序）

原先的迁移方案写的是「上收能力 + 接引用 + 去内嵌 mcpServers」。实测发现第三步行不通：

- `lib/ability-context.js:79-85` 把 ability 的 `mcpServers` 只渲染成**依赖声明**，原文写着「是否挂载由宿主决定，未实际提供的工具不要假装调用」；
- 也就是说，运行时目前**不会**因为方案包引用了 `erp-ledger-core` 就替它挂上 `fd-erp-ledger-mcp`。

所以试点只做「声明引用」，**保留** pack 自己的 `mcpServers`。先拆工具面会把在跑的 ERP 团队打断——这是顺序问题，不是取舍问题：

> 迁移顺序修正为：①方案声明 `abilityRefs` → ②宿主实现「按 ability 声明代挂 MCP」→ ③才能拆 pack 内嵌的 `mcpServers`。
> ②未完成前，③一律不做。

## 3. 域真实形状（为什么这个域是对的样板）

- 18 个编排型包里，多数是「一个岗位群一个包」（billing / credit / invoice / payables / posting / fact-intake 各自的 fleet 与 roles 两包），能力全部内嵌在各自的 skills 里；
- 能力侧只有 1 个 `erp-ledger-core`（账本读/写/裁决三工具面），它其实被这些方案**共同需要**——这正是「能力上收、方案只声明」的教科书场景；
- 也因此这个域不需要先拆包：先把引用接上，重复 skill 的收敛（R3）等宿主代挂做好再动。

## 4. 可复跑

```bash
python3 scripts/pack-fixture-from-fleet.py --fleet-dir ~/finddata/fleet-packs/erp --out /tmp/erp.json
python3 scripts/lint-pack-ability-layering.py --packs-fixture /tmp/erp.json \
  --ability-source tests/fixtures/pack-ability-layering/abilities-erp.json \
  --expect-clean "ERP 订单到收款团队"          # 迁移完成的判据：该包零违规、退出 0
```

## 5. 没做完

- 其余 17 个 ERP 编排包仍未声明 `abilityRefs`（R1 红着，不是绿）；
- 「宿主按 ability 声明代挂 MCP」是新增能力，本期只记录结论与代码位置，未实现（属 ability-layer 的新故事，不塞进本 change）；
- fleet-packs 的改动推到 main 后，**注册表侧的 pack 定义尚未同步**（注册表 pack 与 fleet-packs 不是同一份数据），线上 ERP 团队的行为此刻不变。

## 6. 验收实跑与一个被判据抓出来的 bug（2027-01-01 当日补记）

把 change 里的 4 条验收当命令逐条跑，结果如下（全部本机实跑，非推演）：

| 验收 | 命令要点 | 结果 |
| --- | --- | --- |
| A1 引用声明 + 校验器 | `validatePackManifest(erp-order-to-cash-fleet)` | `errors 0`；`abilityRefs ["erp-ledger-core@^1"]`；`mcpServers 1`（工具面在） |
| A1 迁移到位判据 | 离线快照 + `--expect-clean "ERP 订单到收款团队"` | 零违规、退出 **0** |
| A3 未迁移包仍红 | `--expect-clean "ERP 计费规则与费用团队"` | `['R1']`、退出 **1** |
| A4 蓝图校验 | `check-product-blueprint.mjs ability-layer.yaml` | OK，16 story，version 10 |

第一次跑 A1 时抓到真 bug：脚本打印「零违规」，退出码却是 **1**。原因是收尾仍按全域 `fail>0` 判死——那样的闸永远无法让「一个包迁移到位」单独转绿，等于判据失效。

修法（不是打补丁绕过）：把退出码裁决抽成纯函数 `verdict_exit_code(expect_mode, expect_bad, ratchet_fail, baseline_mode, fail_count)`，语义写死为
「`--expect-clean` 只对被点名的 pack 负责，域内其他包的历史欠账不算本次失败；棘轮增量仍然阻断」。自检补 5 条退出码用例（expect-clean 绿/红、默认模式、棘轮模式、expect 绿但棘轮增量），`--self-test` 现输出 `cases 7 / verdict_cases 5`。

CI 同步加了三步真判据（都是离线可复现的）：已迁移包必须退出 0、未迁移包必须仍非零（防止"域已开始迁移"被讲成整体转绿）、试点 manifest 必须过校验器且 `mcpServers` 非空（防止有人提前拆工具面）。

这一条也是本域试点的真正产出之一：**"迁移到位"必须能被一条命令回答，且这条命令自己要先被自检回答。**
