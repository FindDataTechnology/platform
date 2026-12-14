# Proposal

## Why

`installPack` 不比较已装版本（pack-store.js 原 483-531），而
`openspec/specs/pack-installation/spec.md:140` 明令「downgrade SHALL NOT be
offered」。v5 → v1 是普通「replace」路径，会把 v5 独有的技能/bot 当作
「新版已删」而 prune —— 静默销毁已装内容。

## What Changes

1. `installPack` 读到 `previous = db.getInstalledPack(packId)` 后，若
   `ver < previous.version` 且未显式 `force` ⇒ 409 `pack-downgrade-refused`，
   零写入。
2. `force: true` 允许显式降级（与卸载/prune 的 force 同一语义）；同版本重装不受影响。

## Impact

- 文件：`pack-store.js`。
- 风险：低——只在版本号下降时新增拒绝；首次安装/升级/同版本不变。
- 负例自证：装 v5 后装 v1 ⇒ 修复前 200 且 v5 独有技能被删；修复后 409 且内容保留；
  `force` 下仍可降级。
