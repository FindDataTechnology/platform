# Tasks

## 1. 方案与文档（本 change 交付）

- [x] 1.1 proposal/design/spec 落正本（命名 `facet-tide`、peer facet、D2 选 A 命令面）。
- [x] 1.2 **README 草稿**（`drafts/README.facet-tide.md`）：英文主 + 中文副，定位一句话、与 facet/openspec 关系、quickstart、命令面、gate 纪律、License。
- [x] 1.3 README.zh-CN 草稿。
- [x] 1.4 `openspec validate opensource-facet-tide --strict` 通过。

## 2. 拆仓前置核查

- [x] 2.1 **facet 可公共安装（已核，2026-12-10）**：`npm view @finddatatechnology/facet` → 0.5.0，registry=官方 npmjs.org。peer 装得上，blocker 解除。原文：——确认 `@finddatatechnology/facet` 能从不依赖私有的源装到（public npm 或公共 registry）。不能则开源 tide 的 peer 装不上，先解决 facet 的分发。如实记录。
- [x] 2.2 （已完成）判据能力上移 facet/acceptance/acceptance.js；tide 侧 run-card-bridge、tide-acceptance-probe 改 import facet；task-flow/blueprint-validate 改 re-export。闭包 113→51，零私有泄漏。原文：与其中「仍直接 import 主仓内部模块」的位置（`server/acp-local-harnesses`、`agent-runner/harness/acp`），逐处定为「改走 facet 命令」或「facet-tide 自带极薄 ACP 适配」。
- [x] 2.3 （已完成）闸本体未改，契约不变。原文：、`FACET_BIN`、`--facet-harness/--model` 的对外契约在拆仓后不变。

## 3. 拆仓与发布（方案批准后执行）

- [x] 3.1 （已完成）仓已建于 github，private，26 文件推送。原文：（MIT LICENSE、README、package.json `name@finddatatechnology/facet-tide` / `bin:{tide}` / `peerDependencies:{@finddatatechnology/facet}`）。
- [x] 3.2 （已完成）`scripts/build-facet-tide.mjs` 生成 22 文件闭包到 dist-opensource/facet-tide，import 零改写。原文： + `lib/*`（wave-ledger/turn-claim/tide-dispatch/tide-convergence/tide-task-card/tide-run-backlog），去主仓内部 import（按 2.2）。
- [x] 3.3 （已完成，真跑）拷包到 /tmp：无 node_modules 报缺、链 better-sqlite3 后 `tide help`/`status` 正常——包自足。原文：：干净目录装后 `tide help` / `tide status` 跑（CI 是判官；8GB 不本地 build 全量，装冒烟即可）。
- [x] 3.4 （已完成）npm 发布 `@finddatatechnology/facet-tide@0.1.3`（latest）；干净目录真装 `tide help/status` 跑通。原文：（首版 v0.1.0）。
- [x] 3.5 （不需再做）主仓 `facet tide` 直接 import 仓内 tide——仓是源、包由 build 脚本生成，`facet tide` 内置转发即自足；不引 PATH-forwarder（多一个失败面）。原文：；删主仓 tide 重复实现或留一版 re-export 兼容。

## 4. 收口

- [x] 4.1 （已完成，见 notes）notes 记录：与 openspec 的地位对齐、peer 依赖的硬前置（facet 公共可装）、拆仓即删重复防漂移。
- [x] 4.2 README 已随 github 仓 PUBLIC 可见；首屏「基于 facet 的 spec-driven 编码编排」+ quickstart（npm i + 三命令）就位。
