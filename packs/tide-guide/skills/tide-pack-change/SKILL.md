---
name: tide-pack-change
description: 改 tide 编制（岗位 persona、技能、工具面、编制成员）的标准流程：改 template.json 单一真源 → cast --check → 真铸 → 发布前闸。当用户说改审核岗/改编制/调整 persona/给岗位加技能/改 tide 工具面时使用。
allowed-tools: Bash(openspec:*), Bash(python3:*), Bash(node:*)
license: MIT
metadata:
  author: finddata
  version: "1.8.1"
---

# 改 tide 编制（tide-pack-change）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试（后两级与第一级语义等价）；档位与降级见 `tide-onboard`。
tide 的编制只有一个手写真源：`fleet-packs/tide/<pack>/template.json`（结构）+ `cast.json`（壳字段）。`manifest.json` 是铸造产物，**禁止手改**。

## 先判改哪层
| 你要改的 | 改哪里 |
|---|---|
| 岗位 persona / 职责 / 提示词 | `tide/<pack>/template.json` 的 `agents[].persona`；fleet 成员用 `promptTemplate` |
| 岗位能用的技能 / MCP 工具 | 同文件 `agents[].resources`；工具面还要同步 `paas-tide/server/tide-topology.js` 的 `TIDE_ROLE_TOOLS` |
| 新技能入包 | `template.json` 的 `skills[]`（正文内联）；外部技能带 `provenance` |
| 运行时工具面上限 / 车道 | `paas-tide/server/tide-topology.js`（与 pack 双处同改） |

## 固定顺序（缺一步都算没改完）
```bash
cd fleet-packs
python3 tooling/cast_fleet_template.py tide/<pack> --check      # 1. 现状漂移：drifted keys 必须为空
python3 tooling/cast_fleet_template.py tide/<pack>              # 2. 真铸：派生 manifest，触发拓扑前置闸
python3 ~/.agents/skills/facet-pack-builder/scripts/validate_manifest.py tide/<pack>/manifest.json
python3 tooling/check_en_coverage.py tide/<pack>/manifest.json  # 3. 新增技能必须补 i18n.en 描述
```

## 怎么判过
- `--check` 输出 `CHECK OK`（没有 `drifted keys`）。
- 真铸退出 0，前置的 `validateTideTopology` 不报 `TIDE_*` 错误。
- `validate_manifest.py` 无 provenance / 枚举错误；`check_en_coverage.py` 报 en 全覆盖。
- 改了两仓就两边都提交：只改单边，另一仓的闸会红。

## 人会犯的错
- 手改 `manifest.json` 当发布源——下次铸造就丢；只改 template。
- 只改 pack 的 `mcpTools`、不改 `TIDE_ROLE_TOOLS`（或反过来）——双处一致闸判红，错误码指回缺的那处。
- vendor 技能忘写 `provenance`：`{kind, origin, revision, license}`，revision 要 40 位 commit。
- 新增技能只建目录、没进 `skills[]` 和 `i18n.en`——装不上或 en 覆盖红。

## 失败了怎么办
- `drifted keys = [...]`：manifest 与 template 不一致——重铸，不要手补 manifest。
- `TIDE_ROLE_MCP_TOOLS_WIDEN`：某岗工具超出 duty 上限——缩回，或改 `TIDE_ROLE_TOOLS` 并写清论证。
- `TIDE_ROLE_MCP_TOOLS_REQUIRED`：某岗丢了 `memory_query` / `memory_read_page`——补回。
- `official_en_coverage_incomplete`：补 `i18n.en.skills.<name>.description`。
- 拓扑闸说无法验证：`PAAS_ROOT` 没指向含 `server/tide-topology.js` 的检出。

## Input
- **参数缺省**：`<pack>` 缺省时推断最近提到的 pack 名（如 `tide`、`tide-guide`）；`--change` 缺省用当前 change。`fleet-packs/` 路径在当前工作区根下。
- **歧义**：多个 pack 同时被改、或改哪层不清楚——按「先判改哪层」表让用户确认，不要猜。

## Handle states
- **If `--check` 输出 `CHECK OK`**: 无漂移，进真铸。
- **If `--check` 有 `drifted keys`**: manifest 与 template 不一致——重铸，不要手补。
- **If 真铸退出非 0**: 前置 `validateTideTopology` 报 `TIDE_*` 错误——按错误码修 template 或 `TIDE_ROLE_TOOLS`。
- **If `official_en_coverage_incomplete`**: 补 `i18n.en.skills.<name>.description` 再重跑。

## Output
- **全流程通过**: 报告「编制已改并发布」，列出新增/修改的 agents/skills，检查清单全绿。
- **失败**: 报告哪个闸红了、错误码和下一步修复建议。

## Guardrails
- 不手改 `manifest.json`——它是铸造产物，只改 template。
- vendor 技能必须写 `provenance: {kind, origin, revision, license}`，revision 要 40 位 commit。
- 只改一边（pack 或 topology）会红——双处同改。
- 新增技能必须同步 `skills[]` 和 `i18n.en`——缺一处装不上或 en 覆盖红。

## Entry types
- **Vague / 模糊**: 用户说「改一下审核岗」「加个技能」——从「先判改哪层」表推断改哪层。
- **Explicit / 明确点名**: 用户说「改 tide-pack-change 的 persona」「add skill to tide-guide」——直接执行。

判定细节、六档 toolFace、负例构造见 references/pack-change-internals.md（agent 用）。harness 选择与陷阱见同包 `tide-dispatch` 的 `harness-matrix.md`（agent 用）。