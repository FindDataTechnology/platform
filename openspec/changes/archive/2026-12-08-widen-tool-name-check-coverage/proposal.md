# Proposal: widen-tool-name-check-coverage

## Why

「包里声明的每个工具，必须在服务端真存在」这道判据现在分层实现：spine 投影（活体 registry）核它认识的服务；`fleet-packs/tooling/check_tool_names.py` 补投影不认识的四个（`fd-memory` / `fleet` / `fleet-architect` / `actions-mcp`，读别的仓源码）。

它自己的 docstring 就记下了这个坑：

> 「未核」不等于「都对」：2026-11-17 实测 46 份人口里 **25 份从没进过闸**，而终判仍打「✅ 全部在册」。

今天实测仍然是同一形态，而且更大：`population: 78 份 manifest.json`，`已核工具名 136 个，不在册 0 个，未核文件 **46 份**`，汇总 `降级 25`。退出码 0 —— **"未核"不改终判**，只在尾行打 `⚠` 与 `DEGRADED:`。

这与 `judge-domain-must-not-narrow-beneath-its-name` 吻合：**域被静默收窄**。机制是结构性的：`check_tool_names.py` 的 `SOURCES` 只有四个 registry，而 pack manifest 里出现的 `registryName` 有 **28 个**，其中 **24 个不在 `SOURCES` 里** —— 这些都落进"未映射，未核"，而未被核不改变退出码。

## What Changes

- **把「未核」升为失败**：未核是否阻断**由判据域决定**——当未核的 manifest 引用了本仓能定位源码的服务，必须真核；只有真的无法定位源码（第三方/纯 registry 服务）才允许计入「未核」，且必须有**声明式的豁免清单**。
- **扩大源码映射的判定方式**：不维护第二份手工 `SOURCES`，而是**从包自身的 tool-surface / manifest 推导源码位置**（`workspace-inventory.json` + `tool-surface.json`）。凡是能推导的，必须真核。
- **未核上限判红**：给未核比例一个**显式上限**（首版 0.10，可 CLI 覆盖），使"域缩窄"本身成为一个会红的量。
- **`degraded` 同样升级**：spine 投影那一边（降级）也进入同一计数与上限，不得只影响"是否打 ⚠"。
- **判据自证域**：闸 MUST 输出「人口 / 已核 / 已声明豁免 / 未核」四个数，并断言「已核 + 已声明豁免」覆盖其名称声称的域；不一致即红。

## Capabilities

### New Capabilities

- `pack-tool-name-coverage`：包声明工具名核查的覆盖面契约——可核来源必须真核、不可核来源必须有声明豁免、未核比例有上限、判据必须自证其求值域。

## Impact

- `fleet-packs/tooling/check_tool_names.py`：源码映射从手工四表扩为"能推导就推导"；未核上限；求值域自证。
- `fd-infra-deploy/tools/fd_hygiene_check.sh` 第 ⑰ 项：把"未核"从仅告警改为按上限判红。
- `fleet-packs/tooling/tool-name-exemptions.json`：豁免清单（数据文件，每条带理由与复核期限）。
