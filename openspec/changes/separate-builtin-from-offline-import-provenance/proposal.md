# Proposal

## Why

`installed_packs.source` 原本只有 `bundle` / `market` 二值：平台自举安装的知识库、永忆、智语与用户离线导入的第三方包都落到 `bundle`，「我的功能集」读面把两者都标成「离线安装」。这把平台内置能力说成用户动作，也让内置包的更新语义与市场包混淆。本 change 把来源拆成三值（market / bundle / builtin），读面按来源给不同语义；代码已落在 `paas gitee/main`（c5385eea4、c20c5b73c），本提案补齐 paas 仓内的能力 delta，使实现与规格可核。

## What Changes

- `upsertInstalledPack` 的 source 闭集扩为 `{market, bundle, builtin}`，未知值仍回落 market；自举安装写 `builtin`，离线导入继续写 `bundle`，市场安装写 `market`。
- 一次性幂等迁移 v153 把历史上由自举写成 `bundle` 的 `knowledge` / `memory` / `zhiyu`（version=1）改标 `builtin`。
- 「我的功能集」三态徽标：builtin→「平台内置」、bundle→「离线安装」、market→无；新增五语 `packs.mine.sourceBuiltin`。
- 内置包的市场 `hasUpdate` 恒 false（不在市场），不展示市场升级动作。

非目标：不改离线导入的 manifest 校验链与购买闸；不搬实现体/数据；不把内置包发布到市场。

## Capabilities

### New Capabilities

- `pack-source-provenance`：已装包的来源闭集、写入与迁移判据、读面三态徽标及内置包更新语义。

### Modified Capabilities

- 无。

## Impact

- `db.js`：`upsertInstalledPack` 来源闭集与返回值；migration 153。
- `server/builtin-pack-bootstrap.js`：自举写 `source: "builtin"`。
- `server/routes/packs.js`：离线导入写 `source: "bundle"`。
- `web/src/components/packs/MyPacksView.tsx` + `web/src/locales/*/common.json`：三态徽标与 i18n 键。
- `test/builtin-pack-provenance.db.test.mjs`：真库红绿对照。
