# Tasks

## 1. 复现（红）

- [x] 1.1 fixture：装 v5（含 v5-only 技能）后装 v1 ⇒ 修复前 200 且 v5-only 被 prune（修复后断言 409）。

## 2. 修复

- [x] 2.1 `installPack` 在 `previous` 读出后判 `ver < previous.version`，未 `force` 抛 409 `pack-downgrade-refused`（含 installed/requested）。

## 3. 验证（绿 + 负例）

- [x] 3.1 `node --test scripts/test-pack-upgrade-prune.mjs`：降级被拒、v5 内容保留、安装版本仍为 5。
- [x] 3.2 `force: true` 才降级，并按普通 prune 清掉 v5-only。
