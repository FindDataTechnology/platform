# mobile-interaction-ci-green — 修复 FACET/交互面合并后 CI 的陈旧断言与 lint 红

## 为什么

2026-12-31 的 `fb86327d63` 之后，公开快照 CI（`FindDataTechnology/platform`）持续红：lint 1 error、8 个 unit shard、PostgreSQL lane、e2e 聚合全挂。在本机同一 HEAD 复跑，至少四条是**已合入行为变更没跟上测试**造成的陈旧断言，不是产品回归：

1. `scripts/test-pack-workbench-model.mjs:196`：`resolveSelection(null, model)` 在今天 07:53 的 `b9b7847060` 里从「落到第一个 pack 看板」改为「落到 home 看板总览」（新行为有注释说明：不替用户挑可能加载失败的 pack 看板），旧断言仍期望 `{kind:'pack', packId:'p2A', view:{boardId:'ops-overview'}}`。
2. `scripts/test-contract-sections-shared.mjs:49`：断言 `AgentSpecSheet.tsx` 从 `@/components/packs/ContractSections` 导入；225 提交合并后 `web/src` 改为符号链接布局，实际导入是 `./ContractSections`。
3. `scripts/test-gateway-assembly.mjs`：断言「SPA fallback 必须排除 API 前缀」在合并后的装配写法上红。
4. `./node_modules/.bin/biome check . --diagnostic-level=error`：`packages/facet-kernel/src/work-store.js:768` 未使用的 `exec`，`scripts/probe-gate-receipt-identity.mjs:80,175` 两处 `noThenProperty`。

e2e 聚合的 `shards/*.json ENOENT` 是以上红的连带伤害（分片报告未产出），不作为独立修复目标。

## 故事与判据

- story: `product-blueprints/mobile-clients.yaml#S-mobile-touch-and-perf-gate`（触控与性能硬门，CI 绿是后续所有移动端迭代的前置）
- 判据必须在真实缺陷上红过：上述四条命令在 HEAD `fb86327d63` 本机逐条确认 exit 1。

## 范围

- 修断言时**只能改测试对当前正确行为的期望**，不准放宽产品行为、不准 `skip`、`--test-force-exit`、加豁免或删断言。
- 每条被测行为要有负例自证（把产品行为改回旧写法，断言必须红）。
- 不在本 change 内修与本波无关的其它 shard 失败；若发现新的红，记录到 `notes/` 并另开 change。

## 非目标

- 不动 `tide` 台账、不动发布配置、不做 GitOps tag bump。
