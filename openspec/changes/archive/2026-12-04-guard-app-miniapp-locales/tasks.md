# Tasks

## 1. 确认各源树的 locale 真源

- [x] 1.1 app（Expo）：`app/src/i18n/{zh-CN,en}.json` 为真源（扫 `app/src/**`，对这两个文件校验）。确认 app 无其它 i18n 资源。
- [x] 1.2 miniapp：实际**无 i18n 运行时、也无 t() 调用**（文案为中文/英文镜像字面量）。仍纳入扫描，其 localeSource 取 web（未来 t() 按它镜像的 web 词表校验）。

## 2. 扩 check-locales 源树 + 按树校验

- [x] 2.1 `scripts/check-locales.js` 改为按源树 + 对应 locale 源：`web/src`+`facet/web/src`→web locales；`app/src`→`app/src/i18n`；`miniapp/src`→web locales。每个 `t("x.y")` 用该树自己的 locale 集判存在。
- [x] 2.2 复数后缀（`_one/_other/...`）同样按树应用。
- [x] 2.3 报错含树/文件 + 缺失键（`app/src/...`），与现有一致；web 与 app 的 locale 一致性检查各自独立。

## 3. 补齐 app inbox 子树（本 change 直属，不豁免）

- [x] 3.1 `app/src/i18n/{zh-CN,en}.json` 增 `inbox` 子树（各 23 键）：`absent/done/failed/working/laneError/loadError/empty.{waiting,inflight}`，以及 inbox.tsx 动态引用的 `segment.{waiting,inflight}`、`type.*`、`eval.*`，避免运行时裸键。
- [x] 3.2 再跑比对：app 键 0 缺失（app bundle 178 → 201 键，zh/en 对齐）。

## 4. 基线棘轮

- [x] 4.1 app/miniapp 其余既有缺失：**无**（app 补齐后 0；miniapp 无 t()），故 `locale-coverage-baseline.txt` 保持空。
- [x] 4.2 `inbox.*` 为直接补齐，未进基线/未加豁免。

## 5. 验收与负例（实现 sha 78ffc5d5f）

- [x] 5.1 `node scripts/check-locales.js` 绿：web 5 语 + app 2 语 + code-side 全过（7 bundles OK）。
- [x] 5.2 负例红：在 `app/src/__locale_neg.tsx` 放 `t("inbox.definitely_missing")` → 退出 1，指名 `app/src/__locale_neg.tsx` 与该键；删除后恢复绿。
- [x] 5.3 源码比对：app 的 8 个 inbox 字面量键 0 缺失；运行时动态键（segment/type/eval）已一并补齐。
- [x] 5.4 回归：web/facet 输出与基线不变（web 5303 键、code-side OK，基线 0 行）；facet 事故键仍受覆盖。
