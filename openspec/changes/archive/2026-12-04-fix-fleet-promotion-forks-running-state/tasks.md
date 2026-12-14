# Tasks

## 1. 晋升取运行态

- [x] 1.1 `server/routes/fleets.js` 的 `POST /:id/promote`：草稿 `content` 改为由运行态生成——`fleet` 取 `fleet` 行（name/orchestration）、`agents` 取 `db.listMembers(fleet.id)` 的成员运行补丁（title/kind/model/fallbackModel/effort/cadence/kpiSlots/workbench 等），`skills`/`mcpServers` 取实例实际挂载项；不再从 `getInstalledPack(...).manifest` 取模板字段。验证：对一个成员被调过 model+cadence 的模板团队执行晋升，草稿成员值等于 `listMembers` 运行值。
- [x] 1.2 参数槽解析：草稿里的团队/成员配置 SHALL 是实例化后的值，`{{param}}` 不得残留。验证：对带参数槽的模板团队晋升，草稿中 `grep -c '{{'` 为 0。
- [x] 1.3 保留 `_promotion` provenance（sourceFleetId/Name、sourcePackId/Version、promotedBy、promotedAt、forkScope、excluded）。验证：晋升响应与草稿 `_promotion` 字段齐全，`excluded` 仍为 `["记忆","会话历史"]`。
- [x] 1.4 无 pack origin 与 manifest 不可读两条错误码的语义复核：运行态可用时不应再因「manifest 不可读」阻断（除非实例本身无成员/无配置）。验证：成员非空、pack 已卸载的实例仍能晋升出草稿，或给出明确的运行态缺失原因而非模板缺失。

## 2. 五语晋升文案

- [x] 2.1 在 `web/src/locales/{zh-CN,en,ja,fr,es}/common.json` 的 `fleets` 下补 `promote` 块：`title`（含 `{{name}}` 插值）、`body`、`forked`、`notForked`、`ok`、`action`、`notConfigured`、`noOrigin`。验证：五语 `fleets.promote` 均为对象且键集一致。
- [x] 2.2 从 `scripts/locale-coverage-baseline.txt` 删除 `fleets.promote.*` 的存量基线行。验证：`node scripts/check-locales.js` 对新增键不再走「已基线」豁免。

## 3. 验收

- [x] 3.1 单测/集成：新增「晋升取运行态」用例——构造 fleet+members（含调优 patch），断言草稿内容来自运行值、无 `{{param}}`、provenance 正确。
- [x] 3.2 locale 门：`node scripts/check-locales.js` 通过；对生产 bundle 断言 `fleets.promote` 出现在五语 chunk 中（不再裸键）。
- [~] 3.3 真机走查（owner 会话，账号查 `docs/TEST-ACCOUNTS.md`）：对一支在跑团队执行晋升，确认界面文案可读、草稿内容等于实例运行态、`excluded` 明示记忆/会话历史未包含。 （[~] 待部署后 live 验收：需 owner 会话对在跑团队执行晋升；实现 1625591d8 已在 gitee/main）
