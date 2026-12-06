# Tasks

## 1. 先证伪（旧脚本漏检）

- [x] 1.1 把 fd-memory `dist/` 移走：旧 `check-memory-vocabulary-parity.mjs` 退出 0 并打印 agree；新脚本退出 1，`--allow-skip` 时降级且不打印 agree。
- [x] 1.2 造一个空 cell（有 `data/data/app.db` 的 `chat_messages` 表、空 `dsh/sessions`）：旧 `check-rebuild-parity.mjs` 打印 `PARITY OK 0/0` 退出 0；新脚本退出 1。
- [x] 1.3 临时 fixture 含 `facets.categories` 无兜底：旧 `check-facets-guards.mjs` 报 0 条，新脚本报 1 条。
- [x] 1.4 把 `web/dist/probe.js` 塞进 index：旧 `check-tracked-artifacts.mjs` 退出 0，新脚本退出 1。
- [x] 1.5 临时 locale 树删掉 `fr/`：旧 `check-locales.js` 打印 `all 4 locales OK` 退出 0；新脚本因缺失声明 locale 退出 1。

## 2. 修闸并补负例

- [x] 2.1 `check-memory-vocabulary-parity.mjs`：skip 默认失败，`--allow-skip` 显式降级，降级输出不用 agree。
- [x] 2.2 `check-rebuild-parity.mjs`：`compared === 0` 判失败并说明 scope/missing。
- [x] 2.3 `check-facets-guards.mjs`：`GUARDED_FIELDS` 补 `vocabulary/categories/tags`；`test-check-facets-guards.mjs` 补 categories/tags 红证。
- [x] 2.4 `check-tracked-artifacts.mjs`：`FORBIDDEN` 补四个构建产物目录；`test-tracked-artifacts.mjs` 红证遍历每个条目。
- [x] 2.5 `check-locales.js`：声明 `EXPECTED_LOCALES`，缺目录或零键 bundle 即失败。

## 3. 验收

- [x] 3.1 受影响测试：`test-memory-vocabulary-parity`、`test-tracked-artifacts`、`test-check-facets-guards` 全绿。
- [x] 3.2 当前树运行五个闸：新增判据不误伤（locale 的代码侧缺键红为工作树既有并行改动，非本变更引入，旧脚本同样红）。
