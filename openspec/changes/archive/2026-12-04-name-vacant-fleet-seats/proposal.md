# Proposal

## Why

`agent-fleet-templates` 的规格已经要求，实例化时声明的依赖缺位要「逐项降级」且「缺位清单 SHALL 呈现给主人」「待补岗成因 SHALL 在读面以可区分的方式呈现」。服务端做到了：`fleet-provisioner.js:158` 返回的 `missing` 每项带 `{ref, title, kind}`，`conflicts` 还带占用方。

但向导把明细丢掉了：`web/src/components/packs/FleetTemplateWizard.tsx:111` 只取 `res.body.missing.length`，渲染成一句「（N 个岗位因目标缺位降生为空岗，可后补）」（五语同形，见 `packs.wizard.missingTargets`）。主人看得到「有 3 个空岗」，却看不到**是哪 3 个、缺的是什么、下一步该做什么**。

后果：舰队模板 pack 的承诺是「装完得到一支能跑的队」；有空岗本身是设计内的诚实降级，但不可操作的空岗等于把排障成本全推给主人。这是对既有规格「成因可区分呈现」的违背，不是新功能。

## What Changes

- **缺位/冲突清单逐项呈现**：向导在实例化完成后，按 `missing[]` 的每一项渲染「岗位标题 + 缺位成因（kind）+ 可执行的下一步」，而不是只报总数。冲突项（`conflicts[]`）单独一组，带占用方舰队/岗位。
- **成因到动作的映射**（按 `kind`）：
  - `pack-preset`：该岗位应来自 pack 的 persona，未物化——提示重装/修复该 pack，或手动换岗。
  - `existing-persona`：提示去建/选该 persona。
  - `existing-cluster`：提示创建或启用该 cluster。
  - `tool`：该 `server::tool` 未解析——提示检查对应 MCP server 是否已注册/启用。
  - `bot`：提示连接对应渠道或安装提供该 bot 的 pack。
  - `a2a`：提示该外部服务当前不可达。
- **无缺位不渲染空块**：全部解析成功时，不显示空清单。
- **五语**：新增的成因/动作键在 en/zh-CN/es/fr/ja 同形补齐（现有 `missingTargets` 五语同形，照此维护）。
- **服务端不动**：`missing`/`conflicts` 已带所需字段；本变更只改读面。

## Capabilities

### New Capabilities

（无——这是对既有 `agent-fleet-templates` 要求的补齐。）

### Modified Capabilities

- `agent-fleet-templates`：新增一条读面要求——缺位与冲突清单 MUST 逐项呈现岗位标题、成因与可执行下一步，MUST NOT 只呈现计数。

## Impact

- `web/src/components/packs/FleetTemplateWizard.tsx`：`missing`/`conflicts` 由计数改为逐项渲染；done 阶段展示清单与动作。
- `web/src/locales/{zh-CN,en,es,fr,ja}/common.json`：新增按 kind 的成因/动作键（保留既有 `missingTargets` 计数文案可用于汇总行）。
- 测试：组件/单测——给定含 2 个 `missing`（一 `pack-preset`、一 `tool`）的响应，断言两条岗位标题与各自动作出现；无缺位时无空块。
- 无服务端改动，无数据迁移。
