# Proposal

## Why

`POST /api/fleets/from-pack` reads a pack through `registry.packRowPublic` /
`registry.getVersion` without asking `visibleTo` (facet/fleets-routes.js:506-514)。
于是任意登录用户只要知道他人的 `packId`，就能把**私有 pack** 落成自己名下的
舰队（201），`fleetDetail` 随之返回该 pack 的岗位与 KPI —— 违反
`openspec/specs/pack-visibility`「私有 pack 在 install/deploy 面对非 owner
一律按不存在回答」。

## What Changes

1. `from-pack` 在读到 pack 行后先过 `registry.visibleTo(pack, user, {admin})`；
   不可见时以与「不存在」相同的 404 回答（探测不泄露存在性）。
2. 公开 pack 不受影响；owner 与 admin 照旧。

## Impact

- 文件：`facet/fleets-routes.js`。
- 风险：低——仅在写库前多一道可见性判断；对公开 pack 是恒真。
- 负例自证：fixture 用他人私有 packId POST ⇒ 修复前 201、修复后 404 且无舰队写入；
  公开 pack 仍 201。
