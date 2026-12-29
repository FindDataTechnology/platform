# Tide 多开发模式快速上手教程

> 适用版本：FACET runtime `9bad744f2f` 及以上（`facet mode` / `facet sprint` / `/sprint` 看板）。
> 目标：用 10 分钟从“选模式”走到“跑一批、看证据、做实验、做阶段覆盖”。

## 0. 先确认当前版本与可用模式

```bash
node facet/cli/facet.js mode list --repo .
node facet/cli/facet.js mode validate --strict-abilities --repo .
```

预期：看到 8 个内置模式（`fast-sprint` / `bdd` / `spec-driven` / `ddd` / `discovery` / `tdd` / `hybrid` / `solution-design`），`ok: true`，`abilityWarnings: 0`，并显示当前 `active` 模式。

> 本地 runtime 版本：
> ```bash
> node ~/.facet/runtime/current/facet/cli/facet.js mode list --repo ~/.facet/runtime/current
> curl -s http://127.0.0.1:3155/api/health
> ```

## 1. 不知道选什么模式：让推荐器给排序

```bash
node facet/cli/facet.js mode recommend --goal "先做领域建模和限界上下文，再补行为验收" --repo .
```

常见选择：

| 你的场景 | 推荐模式 |
| --- | --- |
| 批量实时缺口、持续交付 | `fast-sprint` |
| 行为口径/验收场景优先 | `bdd` |
| 接口、协议、契约先固化 | `spec-driven` |
| 业务域复杂、边界不清 | `ddd` |
| 方向未定、先调研取证 | `discovery` |
| 逻辑复杂、回归风险高 | `tdd` |
| 一批工作跨多个方法阶段 | `hybrid` |
| 领域能力方案评审/迭代 | `solution-design` |

也可以让系统自动选：`facet mode use auto`，泵下一批会按运行中实验或推荐器决定。

## 2. 选择并激活一个模式

```bash
node facet/cli/facet.js mode use ddd --repo .
node facet/cli/facet.js mode show --id ddd --repo .
```

`mode use` 校验通过后原子写入 `~/.facet/dispatch/dev-mode`，泵下一批生效；已开始的 sprint 不会被改动（`modeSnapshot` 固定）。

## 3. 规划一批 Sprint 并查看执行

```bash
# 先干跑看规划结果
node facet/cli/facet.js sprint plan --repo . --mode fast-sprint --dry-run

# 查看当前批次
node facet/cli/facet.js sprint status
node facet/cli/facet.js sprint show --id <sprintId>
```

看板：

```text
http://127.0.0.1:3155/sprint
```

看板上可查看：

- 当前批次、开发模式、方法阶段/门禁；
- **开发模式选择面板**：当前 active 模式、8 个模式卡片（阶段链、门禁/文档/角色数、能力缺失提示）、按目标/策略推荐（`balanced|reliability|speed`）与一键切换；
- 每包阶段进度、门禁结果、文档对象校验状态；
- 能力装配（packs/skills）与缺失提示；
- 记忆绑定、A2A 投递与手工补发；
- 阶段覆盖表单；
- 实验面板（存在实验时显示）。

机器读同一份数据：

```bash
curl -s http://127.0.0.1:3155/api/tide/sprint
curl -s http://127.0.0.1:3155/api/tide/sprint?view=summary\&column=attention

# 模式目录（列表/阶段/门禁/文档/能力装配/当前 active）
curl -s 'http://127.0.0.1:3155/api/tide/modes?repo=.'
# 按目标推荐（默认带历史效果；noHistory=1 关闭）
curl -s 'http://127.0.0.1:3155/api/tide/modes/recommend?goal=先做领域建模和限界上下文&strategy=balanced&repo=.'
# 本地同源切换 active 模式（仅本地 loopback 写面；托管只读）
curl -s -X POST http://127.0.0.1:3155/api/tide/modes/use \
  -H 'Content-Type: application/json' -d '{"id":"ddd","repo":"."}'
```

`/api/tide/modes` 返回 `schema=tide-development-modes/1`、`active`、`count`、`modes[]`（每项含 `method.stages/gates/roles`、`documents`、`abilityBinding` 与缺失 packs/skills）与 `capabilities.use`；`/api/tide/modes/recommend` 返回 `tide-mode-recommendation/1` 与 `recommended/candidates`；`/api/tide/modes/use` 校验后原子写 `~/.facet/dispatch/dev-mode`，支持 `id=<modeId>|auto|none`，只影响下一次规划（当前 sprint 的 `modeSnapshot` 不变），托管部署不注册写路由（404）。

## 4. 做一次“每包阶段覆盖”

当某个工作包需要临时换阶段方法，但不想改整个模式：

1. 在 `/sprint` 点击任务卡片打开详情；
2. 找到「阶段覆盖（STAGE OVERRIDE）」；
3. 选阶段、填 `method/role/practices/exitCriteria/note`；
4. 点「保存覆盖」。

等价 CLI：

```bash
node facet/cli/facet.js sprint stage-override \
  --id <sprintId> --packet pkt-001 --stage discover \
  --method "TDD 验证驱动发现" --role worker \
  --practices "先写契约;再补实现" --note "阶段切换"
```

要点：覆盖写入 `packet.stageOverrides` 与 `stageOverrideLog`；只影响后续阶段提示词/责任投影，不绕过门禁；已 `integrated/landed` 冻结；`--clear` 可清除。

## 5. 跑一次跨 Sprint 模式对照实验

看板 `/sprint` 的「模式对照实验」面板可直接操作（仅本地同源写面）：填写实验 ID、对比模式（`bdd:1,tdd:1`）、目标、最小样本、回退模式，勾选“启动后把 active 切为 auto”后启动；实验运行中可「停止并保存结论」或「按裁决应用并停止」，停止后可「应用结论」。托管只读部署显示 CLI 提示。

HTTP 等价：

```bash
curl -s http://127.0.0.1:3155/api/tide/modes/experiments
curl -s -X POST http://127.0.0.1:3155/api/tide/modes/experiments/start \
  -H 'Content-Type: application/json' \
  -d '{"id":"exp-bdd-tdd","modes":"bdd:1,tdd:1","goal":"对比行为验收与测试先行","minSamples":3,"fallbackMode":"fast-sprint","activate":true,"repo":"."}'
curl -s -X POST http://127.0.0.1:3155/api/tide/modes/experiments/stop \
  -H 'Content-Type: application/json' -d '{"id":"exp-bdd-tdd","note":"manual stop"}'
curl -s -X POST http://127.0.0.1:3155/api/tide/modes/experiments/apply \
  -H 'Content-Type: application/json' -d '{"id":"exp-bdd-tdd","repo":"."}'

# 导出实验报告 / 查看模式历史统计
curl -s 'http://127.0.0.1:3155/api/tide/modes/experiments/report?id=exp-bdd-tdd&download=1' -o experiment-report.json
curl -s http://127.0.0.1:3155/api/tide/modes/stats
```

看板实验面板提供「导出报告 JSON」按钮；「模式效果对比」面板按历史 sprint 聚合各模式的完成率、关注率、重试率、均耗、文档问题、高频失败门禁、A2A 投递与可展开的阶段明细（与 `GET /api/tide/modes/stats` 同源）。

`GET /api/tide/modes/experiments` 返回 `viewSchema=tide-mode-experiments-view/1`、`active`、`activeExperimentId`、`experiments[]`、`capabilities.write`；`start` 校验所有模式/回退模式后写 `~/.facet/dispatch/mode-experiments.json`，`activate:true` 才把 active 切为 `auto`；`stop` 保存 `result`，`autoApply:true` 且存在 `decision` 时才应用；`apply` 无 `decision` 返回 409 `MODE_EXPERIMENT_NO_DECISION`（fail-closed），运行中实验先停止再写 active。托管部署不注册写路由，`capabilities.write=false`。

CLI 等价：

```bash
# 启动实验（--activate 同时把 active 切为 auto）
node facet/cli/facet.js mode experiment start exp-bdd-tdd \
  --modes bdd:1,tdd:1 --min-samples 3 \
  --fallback-mode fast-sprint --activate --repo .

# 查看实验状态与 verdict
node facet/cli/facet.js mode experiment status --sprint-dir ~/.facet/sprint

# 让后续 sprint 按实验分流
node facet/cli/facet.js sprint plan --repo . --mode auto --dry-run
```

实验运行后：

```bash
# 导出可追溯报告
node facet/cli/facet.js mode experiment report exp-bdd-tdd \
  --out /tmp/experiment-report.json --sprint-dir ~/.facet/sprint

# 仅当 verdict 有 decision 时显式应用
node facet/cli/facet.js mode experiment apply exp-bdd-tdd --repo .
```

也可以在 `stop` 时显式应用：

```bash
node facet/cli/facet.js mode experiment stop exp-bdd-tdd --auto-apply --repo .
```

规则：默认只给建议；没有 `decision` 时 `apply`/`--auto-apply` fail-closed（`MODE_EXPERIMENT_NO_DECISION`），不会静默切换模式。

## 6. 看文档对象是否合格

模式文档默认是对象实例（`format=object`），模板版本和摘要固定在 `mode.json` 中：

```bash
# 查看自定义/内置模板
node facet/cli/facet.js object-template list --repo .

# 深度检查模板、实例与模式引用
node facet/cli/facet.js object-template validate --all --deep --repo .
```

运行后每个包的 `docs/tide/sprints/<sprintId>/<packetId>-*/instance.json` 会经过：

- 模板 pin 一致；
- blocks 结构合法；
- 无未替换占位符；
- refs 可解析；
- 状态为 `review/approved`。

不通过会进入 `verify_failed` 并阻断集成。

## 7. 新增一个公司自定义模式

```bash
# 从现有模式继承一个最小模式
node facet/cli/facet.js mode init acme-ability --from hybrid --name "Acme 能力建设" --repo .

# 编辑 modes/acme-ability/mode.json 后校验
node facet/cli/facet.js mode validate --id acme-ability --strict-abilities --repo .

# 切换使用
node facet/cli/facet.js mode use acme-ability --repo .
```

模式可声明 `extends`、`planning`、`execution`、`prompt`、`materials`、`documents`、`method`（阶段/门禁/角色）和 `bindings`（memory/a2a/abilities）；详细字段见 `docs/tide/fast-sprint.md` 与 `packs/tide-guide/skills/tide-sprint/references/sprint-internals.md`。

## 8. 常见问题

| 现象 | 处理 |
| --- | --- |
| `DEV_MODE_INVALID` / `DEV_MODE_NOT_FOUND` | 修 `modes/<id>/mode.json` / 材料路径后重跑 `facet mode validate --repo .` |
| `abilityWarnings` 非 0 | 检查 `packs/*/manifest.json` 是否包含声明的 packs/skills；`--strict-abilities` 会拒绝 |
| 包卡在 `verify_failed` | 看 `gateResults`/`documentResults`，补文档对象或通过 `facet sprint approve`/`judge` 处理门禁 |
| 实验没有 `decision` | 继续收集样本；`status` 中 `verdict.kind=collecting` 或 `guardrail_breached` 时不会自动切换模式 |
| 看板实验面板无内容 | 没有实验时面板显示「新建对照实验」表单；启动后展示样本/护栏/verdict 与停止/应用按钮，托管只读部署需用 CLI |
| 需要重做某阶段 | 先用 `stage-override` 调整方法；需要回退整段用 `facet sprint reopen` |

## 9. 相关文档

- `docs/tide/development-philosophy.md`：开发哲学、八模式矩阵与选择决策树
- `docs/tide/fast-sprint.md`：Sprint 操作与模式扩展全量说明
- `docs/development-lanes.md` / `docs/development-flows.md`：三车道、流程模板与开发模式分工
- `packs/tide-guide/skills/tide-sprint/SKILL.md`：给智能体的操作技能
