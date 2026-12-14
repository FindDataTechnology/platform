# Design

## Context

See proposal.md — Why. Facts that shape it (2026-12-10, 一手核对):

- **tide 的依赖闭包**（`scripts/tide.mjs` + `tide-run-backlog.mjs` 引用，实测 grep）：
  - tide 专属逻辑：`lib/wave-ledger.js`（依赖 `lib/turn-claim.js`）、`server/tide-dispatch.js`、`server/tide-convergence.js`、`server/tide-task-card.js`、`scripts/tide.mjs`、`scripts/tide-run-backlog.mjs`。
  - **依赖 facet**：`facet/cli/harness-config.mjs`（harness 解析）、`facet/cli/facet.js`（chat/resume）、`server/acp-local-harnesses.js`（ACP spawn）、`agent-runner/harness/acp.js` + `agent-runner/acp-task-runner.js`（ACP 适配）。
- **openspec 的开源形态**（照抄）：`@fission-ai/openspec`，MIT，`github.com/Fission-AI/OpenSpec`，`bin/` + `schemas/` + `README.md`(10.8K) + `LICENSE` + `package.json`（含 repository/license/description）。
- **名字可用**：npm `facet-tide` 与 `@finddatatechnology/facet-tide` 均 404（未占）；github `FindDataTechnology/facet-tide` 不存在（可建）。
- **facet 已是 MIT**；本仓 `LICENSE` 是 MIT。

## Goals / Non-Goals

**Goals**
- tide 能独立 `npm i`、`tide …` 直接跑，README 让外部人 5 分钟懂它是什么、怎么用。
- 依赖 facet 通过 **peerDependency** 显式表达，不 vendored、不复制 facet。
- 与 openspec 同级的开源形态与命名习惯。

**Non-Goals**
- 不改 tide 的行为/gate 语义（纯抽出与打包）。
- 不动主仓 `fd-craw-private`/`platform` 仓名（CONTEXT.md：仓库名属运行时契约）。
- 本 change 不真建 github 仓/发 npm（那是拆仓阶段，见 tasks）；只出方案 + README 草稿。

## D1. 包/仓形态

```
facet-tide/                       github.com/FindDataTechnology/facet-tide  (MIT)
  bin/tide.mjs                    # 今天的 scripts/tide.mjs（已有 shebang + isMain）
  lib/wave-ledger.mjs             # 含 turn-claim 内联或同目录
  lib/tide-dispatch.mjs
  lib/tide-convergence.mjs
  lib/tide-task-card.mjs
  lib/tide-run-backlog.mjs
  README.md  README.zh-CN.md
  LICENSE                         # MIT
  package.json                    # name @finddatatechnology/facet-tide, bin {tide}, license MIT, peerDependencies {facet}
```

- `package.json` 关键字段：`"name": "@finddatatechnology/facet-tide"`、`"bin": {"tide": "bin/tide.mjs"}`、`"license": "MIT"`、`"description": "Spec-driven coding orchestration on facet"`、`"peerDependencies": {"@finddatatechnology/facet": ">=0.5"}`、`"repository"`。

## D2. 与 facet 的耦合：peer，不 vendored

tide 需要 facet 的：harness 解析、`facet chat`（跑回合）、ACP spawn。两条路：
- **(A) 经 facet 的公开面**：tide shell 出到 `FACET_BIN`（默认 `facet`）——`facet chat --harness … --json`、`facet harness list`。**不 import facet 内部模块**，peer 关系只靠命令契约（与 openspec 调 git 同型）。**推荐**——最干净、拆仓后零跨仓 import。
- **(B) import facet 包导出的模块**：需 facet 显式 `exports` 出 `harness-config` 等——耦合更深、要 facet 改包。

选 **(A)**：tide 通过 `FACET_BIN` + `facet chat`/`facet harness` 命令面与 facet 交互（`tide.mjs` 今天已是这个姿势：`FACET_BIN`、`--runner facet`、`facet chat --resume`）。本 change 把**仍直接 import 主仓内部模块**的少数处（`server/acp-local-harnesses`、`agent-runner/harness/acp`）收敛为：要么经 `facet` 命令（raw-acp runner 改调 `facet chat --harness <acp> --json`），要么把 acp 适配器作为 facet-tide 自己的极薄 copy（仅 ACP 协议，无平台依赖）。

## D3. 命令面与入口

- bin `tide` = 全部 `status/list/show/events/dispatch/ask/help`（今天的 surface）。
- `facet tide …` 保留：**主仓内置一份 forwarder 调 `facet-tide` 包**，或拆仓后 `facet tide` 检测 `tide` 在 PATH 上转发。推荐后者（facet 不硬依赖 facet-tide；facet 是底座，tide 是上层）。
- `~/.facet/tide.db` 路径不变（facet-tide 与 facet 同 home 约定）。

## D4. 拆仓步骤（tasks 里细化，本 change 只规划）

1. 在主仓把 tide 模块整理到可移动（去主仓内部 import、参数化 facet 入口）。
2. 建 `facet-tide` 仓（MIT + README + package.json），搬 `bin/` + `lib/`。
3. `npm publish @finddatatechnology/facet-tide`。
4. 主仓 `facet tide` 改为转发；删主仓 tide 重复实现（或保留 re-export 一版兼容）。

## Risks / Trade-offs

- **开源 tida 暴露内部语义**：tide 的 gate/台账语义公开——这是想要的效果（openspec 也公开）；但 README 要讲清"unknown 不算过"等纪律，避免外部误用。
- **facet 不在 npm 公共源**：peer 依赖 `@finddatatechnology/facet` 需可从公共 npm 装（facet 若在私有 registry，外部装不了 tide）。**前置**：facet 也要能公共安装——这是开源 tide 的硬前置，写进 tasks 作为 blocker。
- **拆仓漂移**：搬走后主仓那份若继续改会分叉。缓解：拆仓即删主仓重复实现、只留 `facet tide` forwarder。
