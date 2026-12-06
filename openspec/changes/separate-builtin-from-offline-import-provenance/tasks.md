# Tasks

> 实施已在 `paas gitee/main`；本 change 只补 paas 仓内 delta 以固化契约。

- [x] 1. `upsertInstalledPack` 来源闭集 `{market,bundle,builtin}`，未知值回落 market；返回实际落库值。 — `db.js:4646` 起（c20c5b73c）
- [x] 2. 自举写 `builtin`，离线导入写 `bundle`，市场包不动。 — `server/builtin-pack-bootstrap.js:70`、`server/routes/packs.js:710`
- [x] 3. migration 153 幂等回填三内置 id。 — `db.js:2019-2033`（3ffbe3568 恢复）
- [x] 4. 读面三态徽标 + 五语 `packs.mine.sourceBuiltin`。 — `web/src/components/packs/MyPacksView.tsx:209-218`、locales `common.json:2890`
- [x] 5. 真库红绿测试。 — `test/builtin-pack-provenance.db.test.mjs`（7 例：改前 4 pass/3 fail → 改后 7/7 pass）
- [ ] 6. 上线 ego 与全量 CI：主窗口执行；本机 8GB 禁跑 `node --test` / 浏览器。
