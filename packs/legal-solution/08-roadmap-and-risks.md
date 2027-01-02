# 08 · 路线图 + 风险假设台账 · 法律领域解决方案（识律）

> 槽位 ⑧（非必填但建议）｜ 项目 `legal-solution` ｜ 更新 2026-12-28 ｜ 状态 draft
> 原则：里程碑只写「已发生 + 有证据」的事；候选按价值/成本/风险排序；未拍板的问题单独列，不偷偷拍板。

## 1 · 已发生里程碑（带证据）

| 日期 | 里程碑 | 结果 | 证据 |
|---|---|---|---|
| 2026-12-25 前后 | 法律领域选型：skill 统一为 ability，收敛子领域 pack | 确定「2 个交付壳 + ability 层」方向；删除 8 个旧法律套件（含兼容包，测试环境不留） | 8 个旧 pack id 已不存在；`golden-ability-catalog.json` 仅 2 packs |
| 2026-12-27 | 千面（FACET）能力层上线 | 领域页 `#/domains/serious-text` 8 ability（7 专业 + 1 自助）；跨域目录 `#/abilities`；五语页面；线上镜像 `facet-61b6268` | 线上 `/api/ability-catalog` summary `domains:1 packs:2 packs_ready:2 abilities:8 skills:27 toolkits:1 unassigned_skills:0 unassigned_toolkits:0 issues:0`（`generated_at 2026-12-27T17:49:34.413Z`；2026-12-28 05:12 CST 复核刷新为 `21:12:28Z`） |
| 2026-12-27 | 法律事项工作台 / 领域验证 | 事项工作台（材料/审查表/引证核验/导出交付包）、`/solution` 验证页、`/api/solutions/legal/metrics` | `golden-legal-solution-verify.json`（2026-12-26T18:19:05Z；2026-12-28 匿名访问 401，需登录复核） |
| 2026-12-26 | 真实 E2E 记录（未通过） | 线上 LLM 端到端：材料抽取通过；`review_table` / `batch_review` 均读超时（`error: The read operation timed out`） | `golden-legal-workspace-llm-e2e.json`（`status: fail`） |
| 2026-12-28 | 本素材包 v1 | 8 槽位真源 + 交付图/能力图 + 金样本/反例 + 评审页 | 当时工作区 4 pack / 3 领域 `check-workspace` 全绿；`check-pack` 9 槽位通过 |
| 2026-12-28 | v9 横向纳管 + 评审页上线 | 本包纳入 v9 全领域覆盖（20 pack / 19 领域 / canonical 17/17）；评审页发布 qcnn 短链并写入 `catalog.yaml.online`；同期新增 `law-workbench-matters` 独立素材包 | `catalog.yaml` online 链接 GET 200（2026-12-28 复核）：`https://qcnn004t94ia.doubao.link/app/app_17mt91twuh4` |
| 2026-12-28 | 本素材包 v2（打磨） | 刷新 21:12Z 快照；新增 `verify-golden.py`；更正 skill 计数（27 席位 / 去重 25）与能力图 7 层；验收改为本包 gate；补 `law-workbench-matters` 关系与指标接口 401 说明 | `check-pack` 三段全绿 + `verify-golden.py` 5 组校验通过 + 工作区 `check-workspace` 通过（20 pack / 19 领域 / canonical 17/17，05:24 CST 复核） |
| 2026-12-28 | 评审页 v2 覆盖上线 | 用户确认后用 `lark-cli apps +deploy --app-id app_17mt91twuh4` 覆盖 qcnn 原应用；`catalog.yaml.online` 保持不变 | 发布 release 状态 `finished`；线上评审页为 v2（含 MC-06 / verify-golden / 21:12Z 快照 / N7 关闭） |

## 2 · 下一步候选（按优先级）

| 优先级 | 候选 | 为什么现在做 | 成本 | 完成判据 |
|---|---|---|---|---|
| **N1 · P0** | 产品蓝图 `serious-text.yaml` 升 v9：对齐 2 pack / 8 ability / 27 skill 席位（去重 25）/ 1 toolkit / 4+2 MCP，删掉旧 8 packBindings / 3 faces 口径 | 当前蓝图 v8（2026-12-27）仍描述旧模型，和线上目录不一致，会让后续 agent 读出两套事实 | 中（改文档 + 校验） | 蓝图 v9 与 `/api/ability-catalog` 一致；本包 `check-pack` 不受影响 |
| **N2 · P0** | 线上 LLM E2E 重跑并修超时（对应任务 #10） | `review_table` / `batch_review` 超时导致合同审查链路不可交付；当前 E2E 是 fail | 中（队列/超时治理 + 重跑） | 新 `legal-workspace-llm-e2e` 记录 status pass，matter 审查表/交付物落地，见新日期金样本 |
| **N3 · P1** | 刷新 `domains.json` 的 `solves[0]` 读数（已超 90 天） | 旧读数 2026-09-09 已 stale；demo prompt 是用户第一触点 | 小（真调 `law_reference` + 更新日期） | 新 `as_of` + `authority_verify` 状态回填；不再标 stale |
| **N4 · P1** | `legal_domain_quality` 6/7 → 7/7；cronjobs warn 收口 | 验证页 `overall=attention` 的主要未达标项 | 中 | `/api/solution/legal/metrics` 里 legal_domain_quality pass、cronjobs 不再 warn |
| **N5 · P2** | 在领域目录写清 `serious-text`（识律能力层）与 `law-workbench`（法律事项工作台）的边界并互链 | `domains.json` 里 `law-workbench` 仍是 `backing.kind=none` 的独立条目；v9 已为其单独建素材包 `law-workbench-matters`，但目录侧仍缺互链说明 | 小 | `domains.json` 两处条目说明互相链接；`05` 口径同步 |
| **N6 · P2** | 增加「自助」场景的独立金样本（消费/人身/治安/婚姻家事） | 当前金样本集中在专业检索与合同，自助链路缺少可回放样本 | 中 | 1 个真实脱敏自助会话样本 + 对应反例（超界/缺信息） |

## 3 · 风险 / 假设台账

| # | 风险 / 假设 | 影响 | 当前证据 | 对策 |
|---|---|---|---|---|
| R-01 | **假设**：2 pack / 8 ability 是稳定形态，不再回到子领域拆包 | 若回退，目录、页面、金样本全要重做 | 2026-12-27 上线后目录 0 unassigned、页面五语；旧 8 套件已删 | 任何新增能力先加 ability，不改 pack 壳；评审 HR-01 把关 |
| R-02 | **风险**：线上 LLM 审查读超时 / 429 队列满 | 合同审查与批量审查不可交付 | E2E fail（读超时）；verify 里 LLM blocked（`429 Upstream account queue full`） | N2：重试/退避、队列容量治理、灰度；失败时如实 `blocked/failed` |
| R-03 | **风险**：法律数据过期或效力判断错误 | 用户按旧法条做决策，出现真实损失 | `solves[0]` 已超 90 天；R4 规则 | 到期标 `stale` + 回访；`authority_verify` 非 ok 不得写成现行有效；金样本定期刷新（N3） |
| R-04 | **风险**：蓝图 v8 与线上目录漂移 | 后续自动迭代按蓝图产出旧 pack 口径，返工 | 蓝图 v8 仍写 8 packBindings / 3 faces；与线上 summary 不符 | N1 升 v9；`05` R11 先声明以线上目录为准 |
| R-05 | **风险**：领域质量门未过（6/7）与 cronjobs warn 长期挂起 | 验证页持续 `attention`，可信度下降 | `golden-legal-solution-verify.json` counts：pass 4 / fail 1 / warn 1 / blocked 1；`/api/solution/legal/metrics` 现匿名 401（需登录） | N4：列清单逐项清零；汇报必须带 counts，登录后刷新 metrics 金样本 |
| R-06 | **风险**：敏感信息进入素材包 / 看板 | 隐私与合规事故 | pack API 含 `authorEmail`；材料原文只应在事项内 | 金样本生成即脱敏（`05` R9）；评审前 grep 敏感键 |
| R-07 | **假设**：`law-workbench` 与 `serious-text` 并存但职责不同（事项工作台 vs 能力/入口） | 若边界不清，用户会重复找入口 | `domains.json` 两个条目、backing 不同；v9 为 `law-workbench` 单独建了 `law-workbench-matters` 素材包；`05` 术语 | N5 在目录侧写清边界与互链；能力图里用 `zhiyantai_ws` 表达事项面 |
| R-08 | **风险**：只改图不改源导致评审失真 | 评审被过期视图误导 | `check-pack` 视图新鲜度校验（viewHash） | 遵守 `05` R10；任何图更新必须走 render-views + check-pack |
| R-09 | **风险**：新增 skill 未被任何 ability 认领，目录漂移 | unassigned > 0，issues 冒红 | 当前 0 unassigned | 新 skill 必须挂到既有 ability 或新增 ability；发布前跑 `/api/ability-catalog` 断言 |
| R-10 | **假设**：`law-workbench` 的 Word 修订稿（OOXML `w:ins` + 批注 + 引证核验表）在各编辑器可打开 | 若兼容性差，用户打不开修订稿 | 2026-12-26 决策走 OOXML 文件级方案，不做 add-in | 金样本加入真实打开的 docx（后续 N6 扩展）；不回退到编辑器插件 |
| R-11 | **风险**：把全工作区 `check-workspace` 的结果误当成本包验收 | 并行包 WIP 时误判（假红）或掩盖本包问题（假绿） | 2026-12-28 工作区已扩到 20 pack / 19 领域；当日曾因他包 WIP 全局失败，v10 后 05:24 CST 复查全绿；本包 `check-pack` + `verify-golden` 始终通过 | 本包 gate = `check-pack.mjs` 三段 + `verify-golden.py`；`check-workspace` 仅作回归参考 |

## 4 · 待拍板问题（不偷偷决定）

1. **N1 蓝图 v9 谁改、何时改**：本轮只建素材包，没有改 `product-blueprints/serious-text.yaml`；需要领域 owner 确认是否现在升 v9，以及是否同步改 `legal-text.yaml`。
2. **`law-workbench` 是否并入 `serious-text` 的 pack 清单**：当前它作为独立领域条目存在、`backing.kind=none`、无 abilities；是否要把它纳入同一个领域页的第二入口，或保持独立，需要产品取舍。
3. **合同审查超时修复优先级**：E2E 超时是队列容量、超时阈值还是上游模型问题，需看服务端日志后定；这会决定 N2 的排期。
4. **自助场景的隐私边界**：金样本若要覆盖真实自助对话（消费/治安/婚姻家事），需要先定脱敏规则（哪些字段允许保留）。

> 原「评审页在线托管」及「v2 覆盖线上评审页」已关闭：`catalog.yaml.online` 指向 qcnn 应用，2026-12-28 经用户确认已覆盖为 v2，发布 release 状态 `finished`。

## 5 · 数据新鲜度

| 数据 | 采样时间 | 新鲜度 | 备注 |
|---|---|---|---|
| `/api/ability-catalog` | 2026-12-27T21:12:28Z | 当天 | summary 2/8/27/1/0/0（27 为 skill 席位，去重 25） |
| `/api/solutions/serious-text/abilities` | 2026-12-27T21:12:29Z | 当天 | 同 summary |
| 2 个 pack manifest | 2026-12-28T05:12:00+08:00 | 当天 | 内容已脱敏 |
| `/api/solution/legal/metrics` | 2026-12-26T18:19:05Z | 2 天内 | overall `attention`；2026-12-28 匿名 401（需登录） |
| LLM E2E | 2026-12-26T18:16:18Z | 2 天内（fail） | 待 N2 重跑 |
| `sources/domains.json` | 2026-12-26T21:35:20Z | 2 天内 | sha256 `4bcb0e709963…`；`solves[0]` 2026-09-09 已 > 90 天（stale） |
| 蓝图 `serious-text.yaml` | v8 @ 2026-12-27 | 1 天内 | 旧口径，待 N1 升 v9 |

> 刷新策略：本文件随 `06-golden-samples` 一起更新；任何 > 30 天的读数在评审页标黄，> 90 天标红（stale）。