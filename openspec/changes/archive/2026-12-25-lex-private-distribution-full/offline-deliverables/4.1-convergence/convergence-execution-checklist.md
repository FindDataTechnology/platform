# 法律域供给收敛执行清单（task 4.1）

> 观察期结束、wire 导流协调完成后执行。
> 前置：wire 线出具会签的导流名单 + 下线窗口（见 `notes/0.4-convergence-watch.md` 缺项 1-3）。

---

## 1. 收敛前置确认清单（2026-12-08 基线核验后修订）

> 核验证据见 `reports/4.1-convergence-baseline.md`。状态口径：✅ 已核实 / 🟡 部分可读 / ❌ 缺失。

| 编号 | 前置项 | 来源 | 确认状态 | 持有人 | 备注 / 解除条件 |
|---|---|---|---|---|---|
| PRE-01 | wire 线导流名单（存量法律客户迁移清单） | wire 线会签文档 | ❌ 缺失 | wire 线主理人 + 客户成功 | 必须含 `customer_id`、迁移优先级、目标迁移日、对接人；**解除条件**：会签清单落本 change `notes/`。三仓检索 0 命中（baseline §5）。 |
| PRE-02 | 下线窗口（业务方同意的工具下线时间表） | wire 线会签文档 | ❌ 缺失 | wire 线主理人 + 主窗口裁决 | 含各工具下线日期、回滚预案触发条件；**解除条件**：会签窗口落本 change `notes/`。无下线日期 / 事件 id，不得伪造。 |
| PRE-03 | business-mcp 存量法律客户名单 | wire 后端审计 | 🟡 部分不可读 | wire 后端计量埋点方 + 客户成功 | prod wire-api 库仅到服务级调用方：客户 id 5 `aloadtree@gmail.com`（active，截至 2026-11-21）+ 1 个未关联凭据句柄 `v08nef4o852kgl2ih5xsq`；`tool_name` 6357/6369 为 NULL，**法律域客户子集不可拆分**。**解除条件**：后端按法律域导出客户授权 / 调用清单。 |
| PRE-04 | business-mcp 在册调用量基线 | wire 后端计量库 | 🟡 部分可读 | wire 后端计量埋点方 | 服务级实测 6369 条（customer 轨，2026-11-04 07:14 → 2026-11-21 05:02 UTC，近 30 天 6032）；法律域 8 工具名命中 0，分工具基线不可得。**解除条件**：埋点补齐 `tool_name` 或后端导出法律域调用量。 |
| PRE-05 | lex 入口承接能力验证完成 | prod lex-api 计量库（本次实测） | ✅ 已核实 | 本 lane | **读数已更新为 408**（直连 `fd-legal-search-mcp` 383 + 虚拟 `virtual/lex-legal` 25；2026-10-05 10:21 → 2026-12-02 01:57 UTC；customer 391 / platform 17）。0.4 笔记旧值 218 已过期。双跑现状属实。 |
| PRE-06 | 主窗口裁决通过 | 主窗口 | ❌ 未裁决 | 主窗口 | 最终 GO/NO-GO 决定；须在 PRE-01/02/03/04 齐备后裁决。 |

### GO/NO-GO 判定（2026-12-08）

**NO-GO — `BLOCKED_EXTERNAL`。**

- 阻塞项：PRE-01（导流名单）、PRE-02（下线窗口）缺失（外部跨线协同）；PRE-03/PRE-04 法律域子集不可读；PRE-06 未裁决。
- 执行条件不变：PRE-01 到 PRE-06 **全部确认**后方可执行下线；任一缺失，business-mcp 法律域工具**不得下线**、registry 不得注销、网关不得切流。
- **解除后 1 天内可执行的动作**（前置齐备即启动，不依赖额外协调）：
  1. S1.1 在 `fd-find-data-business-mcp/tool-surface.json` 给 8 个法律工具标注 `deprecated: true`、`authority: "lex-legal"`，跑 surface selfcheck；
  2. S1.2 在 registry 面清单给 lex 入口工具加「唯一权威实现」标识；
  3. S2.2 启动双轨等价抽样（≥100 查询）；
  4. 复核 PRE-03/04 基线并写入迁移进度表。
- 解除条件汇总：wire 线出具会签的导流名单 + 下线窗口并落 `notes/`；后端补齐法律域客户 / 调用量可拆分视图；主窗口裁决 GO。

---

## 2. 收敛执行步骤

> 现状备注（2026-12-08 基线）：当前 `tool-surface.json` 中 8 个法律工具**既无 `authority` 也无 `deprecated` 字段**（baseline §1.2）；registry `wire-customer.yaml` L90/91/95/96/97/98/105/106 仍路由 business-mcp（baseline §1.3）。下列步骤均为前置齐备后的待执行动作，当前状态全部 ☐，不得提前标记完成。

### 2.1 阶段一：文档与注册表更新（T-7 天）

| 步骤 | 动作 | 负责人 | 验收 | 状态 |
|---|---|---|---|---|
| S1.1 | 更新 `fd-find-data-business-mcp` tool-surface.json：法律域工具标注 `deprecated: true`、`authority: "lex-legal"` | business-mcp 维护者 | tool-surface 校验通过 | ☐ |
| S1.2 | 更新 registry：lex 入口工具描述添加「唯一权威实现」标识 | registry 维护者 | registry 审计记录 | ☐ |
| S1.3 | 更新 `lex-mcp-surface` spec：法律域退役边界注记标记已执行 | spec 维护者 | spec delta 同步 | ☐ |
| S1.4 | 更新 `fd-find-data-business-mcp` spec：法律域退役边界注记标记已执行 | spec 维护者 | spec delta 同步 | ☐ |
| S1.5 | 发布面向存量客户的迁移通知（含时间表、迁移指引、支持渠道） | 产品/运营 | 通知发送记录 | ☐ |

### 2.2 阶段二：双轨并行验证期（T-7 到 T-1 天）

| 步骤 | 动作 | 负责人 | 验收 | 状态 |
|---|---|---|---|---|
| S2.1 | 存量客户按导流名单分批迁移至 lex 入口 | wire 线 + 客户成功 | 迁移进度表 | ☐ |
| S2.2 | 双轨对比：同一查询经 business-mcp 法律工具 vs lex 入口，结果等价 | QA | 对比报告（抽样 ≥ 100 查询） | ☐ |
| S2.3 | 监控 business-mcp 法律工具调用量下降趋势 | 运维 | 监控仪表板 | ☐ |
| S2.4 | 确认新客户开通仅走 lex 入口（注册流程去 business-mcp 法律工具化） | 产品/开发 | 注册流程代码审查 | ☐ |

### 2.3 阶段三：工具下线执行（T 天）

| 步骤 | 动作 | 负责人 | 验收 | 状态 |
|---|---|---|---|---|
| S3.1 | business-mcp 部署版本移除法律域工具注册（保留存量客户兼容层） | business-mcp 维护者 | 部署成功、健康检查通过 | ☐ |
| S3.2 | registry 注销 business-mcp 法律域工具（仅保留存量客户 scope） | registry 维护者 | registry 审计记录 | ☐ |
| S3.3 | 更新网关路由：法律域请求全部转发至 lex 入口 | 网关维护者 | 路由表生效验证 | ☐ |
| S3.4 | 验收：新开通路径只出现 lex 入口 | QA | 端到端测试通过 | ☐ |
| S3.5 | 验收：business-mcp 法律工具在册调用仅剩存量客户 | 运维 | 计量报告 | ☐ |

### 2.4 阶段四：回退预案（T+1 到 T+7 天）

| 步骤 | 动作 | 触发条件 | 负责人 | 状态 |
|---|---|---|---|---|
| S4.1 | 回退：重新部署 business-mcp 含法律工具版本 | 严重故障（lex 入口不可用、数据不一致、存量客户大规模投诉） | business-mcp 维护者 | ☐ 预案就绪 |
| S4.2 | 回退：registry 恢复 business-mcp 法律工具注册 | 同上 | registry 维护者 | ☐ 预案就绪 |
| S4.3 | 回退：网关路由恢复双轨 | 同上 | 网关维护者 | ☐ 预案就绪 |
| S4.4 | 事后复盘：根因分析、改进措施 | 任一回退触发 | 全体 | ☐ |

---

## 3. 验收标准（对应 task 4.1 验收条件）

| 验收项 | 判定标准 | 证据来源 |
|---|---|---|
| 新开通路径只出现 lex 入口 | 注册流程、API 文档、控制台均仅展示 lex 入口；business-mcp 法律工具不再出现在新客户可见面 | 注册流程代码审查 + 端到端测试 |
| business-mcp 法律工具在册调用仅剩存量客户 | 计量记录显示：legal domain tools 调用者 ⊆ 导流名单存量客户集合 | 计量库查询（wire 线 pat-mode 后端 + lex 侧 registry） |
| 两侧工具标识与 provenance 对齐不回归 | 抽样对比：lex 入口工具返回 `source="lex-legal"`、`stable_id` 格式统一、`as_of` 非空 | 自动化对比脚本 + 人工抽样 |
| 存量客户迁移完成率 ≥ 90%（下线窗口结束时） | 导流名单中已迁移客户 / 总数 ≥ 90% | 迁移进度表 |

---

## 4. 回滚预案触发条件

| 级别 | 条件 | 动作 | 负责人 | SLA |
|---|---|---|---|---|
| P0 | lex 入口整体不可用 > 5 分钟 | 立即触发 S4.1-S4.3 全量回退 | 值班 SRE | 15 分钟内完成回退 |
| P1 | 关键工具（law_search/law_read）错误率 > 5% 持续 10 分钟 | 触发受影响工具回退 | 值班 SRE | 30 分钟内完成 |
| P2 | 存量客户投诉 ≥ 3 例/小时（迁移后功能异常） | 暂停下线，排查，必要时部分回退 | 产品 + SRE | 1 小时内决策 |
| P3 | 数据一致性对比发现差异（provenance 不对齐、结果不等价） | 暂停下线，定向修复 | 开发 + QA | 4 小时内修复或回退 |

---

## 5. 执行清单与非交互判定

**文件**：

- `scripts/convergence_gate.py` — 前置 / 步骤 / 验收的 GO/NO-GO 闸（2026-12-10 落地）
- `tests/test_convergence_gate.py` — 29 条单测（空样本、字符串 true、未来 as_of 等负例）
- `sample/signoff-blocked.json` — 当前真实状态（NO-GO）的机器可读镜像

用法：

```bash
# 全量闸：记录里每项除 true 外必须带非空 evidence；V3 另需 provenance 报告
python3 scripts/convergence_gate.py gate --record signoff.json --provenance prov.json

# 只核对抽样 provenance（S2.2 的 ≥100 查询）
python3 scripts/convergence_gate.py provenance --samples lex-samples.jsonl --min-samples 100
```

口径：

- 只认结构化记录里的 JSON `true`；`"true"` / `1` / 缺 `evidence` 一律 NO-GO（fail-closed）。
- 空样本、唯一 query 数 < 100、`source` 非 `lex-legal`、`stable_id` 命名空间混用、`as_of` 缺失或晚于当前时间 → FAIL。
- 退出码：0=GO/PASS，1=NO-GO/FAIL，2=输入不可读。

相对设计稿修掉的缺陷：

1. `[[ ! ( ... ) ]]` 是 bash 语法错误，前置判定根本跑不到。
2. `read -p` 逐项问人，无法进 CI，且「敲了 y」不是证据。
3. 最终判定只认小写 `y`，与前面接受的 `Y/y` 不一致。
4. 自称通过不算：V3 必须附 provenance 报告，V4 必须给数值迁移率 ≥ 0.9。

---

## 6. 验收条件映射（对应 task 4.1）

| 验收条件 | 对应执行步骤 | 证据 |
|---|---|---|
| 新开通路径只出现 lex 入口 | S2.4, S3.4 | 注册流程代码审查 + 端到端测试记录 |
| business-mcp 法律工具在册调用仅剩存量客户 | S3.5 | 计量库查询结果 |
| 两侧工具标识与 provenance 对齐不回归 | S2.2, S3.4 | 双轨对比报告 + 验收测试记录 |
| 观察期结束、wire 协调完成后执行 | PRE-01~06 | 会签文档 + 主窗口裁决记录 |

---

## 7. 关键依赖（需 wire 线提供 / 解除条件）

| 依赖 | 所需内容 | 持有人 | 当前可读状态（2026-12-08） |
|---|---|---|---|
| 导流名单 | CSV/JSON，含 `customer_id`、`priority`、`target_migration_date`、`contact_person` | wire 线主理人 + 客户成功 | ❌ 缺失，三仓 0 命中 |
| 下线窗口 | 文档，含 `tool_name`、`offline_date`、`rollback_trigger`、`owner` | wire 线主理人 + 主窗口裁决 | ❌ 缺失，无日期 / 事件 id |
| 存量法律客户名单 | 后端按法律域导出客户授权 / 调用清单 | wire 后端 + 客户成功 | 🟡 仅服务级可读（客户 5 aloadtree + 1 凭据句柄），法律域子集不可拆分 |
| 调用量基线 | 近 30 天法律域分工具调用量 | wire 后端计量埋点方 | 🟡 服务级 6369 条可读；`tool_name` 缺失，法律域 0 命中 |

> ⚠️ 基线详见 `reports/4.1-convergence-baseline.md`。在 PRE-01/02 会签落地、PRE-03/04 可拆分视图补齐、PRE-06 主窗口 GO 之前，4.1 保持 `BLOCKED_EXTERNAL`，工具不得下线。
