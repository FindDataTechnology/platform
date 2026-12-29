# Tasks: verification-scaffold-providers

- [ ] 新增 `lib/verification-providers/index.js`：`register(kind,id,impl,{replace})`/`get`/`list`，未带 `replace` 重复注册返回 `PROVIDER_DUPLICATE`，未知 kind/id 返回 `PROVIDER_NOT_FOUND`
- [ ] 新增五类 provider 内置实现文件（`memory.js`/`rbac.js`/`verifier.js`/`ontology.js`/`paradigm-runner.js`）：`verifier` 的 `maxLevel()` 为 `L0`，`claim.level` 高于 `maxLevel` 时返回 `undetermined`+`not_implemented`，不抛错不 `pass`
- [ ] 新增 `scripts/probe-verification-providers.mjs`：`acc-us-vs-provider-contract-1`（同 kind 两份实现互换后返回键集合相同、`list` 可枚举 id、重复注册无 `replace` 报 `PROVIDER_DUPLICATE`、带 `replace` 覆盖成功）
- [ ] 同探针补 `acc-us-vs-provider-contract-2`（`L2` claim 在只有 L0 的环境得 `undetermined`/`not_implemented` 且不抛错；`L0` claim 有证据时得 `pass`；未知 provider 报 `PROVIDER_NOT_FOUND`）

## 收口

- [ ] 本 change 的探针两条场景全绿
- [ ] `node scripts/check-product-blueprint.mjs --strict product-blueprints/verification-scaffold.yaml` 与 `node scripts/check-story-acceptance-decl.mjs verification-scaffold-providers` 通过
