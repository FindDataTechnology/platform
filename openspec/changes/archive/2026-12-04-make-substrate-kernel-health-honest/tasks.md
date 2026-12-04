# Tasks

## 1. 健康检查去恒真

- [x] 1.1 `lib/substrate-kernel.js`：删除 `_exists("contract") → true` 的恒真分支；`economic` 路由改为真实检查（解析经济路由契约入口并做一次最小调用/形状断言），检查不到时该路由 `ok:false` 且带 `reason`。验证：源码中不再存在对任一路由硬编码 `true`。
- [x] 1.2 其余三路由（harness/pack/memory）同样改为「可解析 + 最小可调用」断言，而非纯 `existsSync`。验证：删除某路由契约文件后，`kernelCapabilities()[route].ok === false`，且 `kernelSummary().ok === false`。

## 2. 版本漂移与宿主消费判据

- [x] 2.1 版本漂移检查：断言 `packages/facet-kernel/package.json` 的 version 与已发布 `@finddatatechnology/facet-kernel` 版本一致（或显式声明 `local-source` 真源并在文档中停止声称消费发布包）。验证：人为改本地版本 → 检查失败并点名两侧版本。
- [x] 2.2 宿主消费判据：至少一个宿主（paas 或 fd-wanxing）真实 import 内核契约，或存在显式 `local-source` 声明文件。验证：两者皆无时 CI 判红，指明「无宿主消费、无 local-source 声明」。

## 3. 探针与验收

- [x] 3.1 `scripts/probe-substrate-kernel.mjs`：断言每路由可调用性，保留四态退出码（无内核 / 有内核无宿主 / 有内核+宿主 / 跨 harness 记忆）。验证：对真落点求值，缺路由时退出码≠0。
- [x] 3.2 负例自证：构造「economic 恒真被移除后」的状态，确认 `/api/config` 的 `kernel.ok` 不再无条件 true，而是反映真实缺口并在 `missing` 里点名。
- [~] 3.3 真机：滚片后 `GET https://platform.finddatatech.cloud/api/config` 的 `kernel` 字段来自真实判据；附证据（响应片段 + 探针退出码）。（留待滚片后真机验证 /api/config kernel 字段；四态探针与负例自证已覆盖，提交 df6a5e1ef）
