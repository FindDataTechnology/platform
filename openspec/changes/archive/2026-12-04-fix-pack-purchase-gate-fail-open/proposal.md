# Proposal

## Why

安装/导入的付费闸（server/routes/packs.js 原 494-506、605-625）在市场上报错
（非 404）时只 `console.warn` 然后**放行**。市场不可达时无法证明用户买过付费包，
于是未购付费包可被安装——这是 fail-open 的权限闸。

## What Changes

1. `POST /api/mypacks/install` 与 `POST /api/mypacks/import-bundle` 的详情查询
   在任何非 404 错误（不可达、5xx、未配置）时一律 **fail-closed**：返回
   `market-unavailable`（保留上游状态码），不进入 `installPack`。
2. 市场可达且「付费未成交」仍是既有 402 `market-purchase-required`；免费条目照旧放行。
3. `{manifest}` 兼容形态的市场 404 语义保持不变（市场说条目不存在时的 legacy 路径）。

## Impact

- 文件：`server/routes/packs.js`。
- 风险：中——市场故障期间安装面整体拒绝（这是有意的安全姿态）；须确保免费条目
  在正常可达时不受影响。
- 负例自证：市场抛 502 且带 body manifest ⇒ 修复前 200 已装；修复后 502
  `market-unavailable`、零写入。
