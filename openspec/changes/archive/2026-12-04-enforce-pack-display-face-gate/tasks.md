# Tasks

## 1. 新增展示面门

- [x] 1.1 `gateway/pack-publish-gates.js` 的 `collectPublishVerdict`：在 `structural` 之后新增 `displayFace` stage，检查 `promise` + 必需 `DISPLAY_FIELDS` + i18n en 覆盖；缺失按字段点名，返回 400/422。验证：注入一个缺 `promise` 的官方 manifest → 判红并点名 `promise`。
- [x] 1.2 作用域：`officialAuthor === true` 时才 enforce；社区作者跳过（或仅 warn）。验证：社区 manifest 缺字段不被拦、官方被拦。
- [x] 1.3 开关 `PACK_DISPLAY_FACE_GATE=warn|enforce`（默认 enforce）：`warn` 时只记日志与响应 warning、不拒；与 `PACK_TOOL_FACE_GATE` 同款语义。验证：两种取值行为符合。
- [x] 1.4 新包 vs 存量：version 1 默认 enforce；存量 pack 的 version-append 默认 warn，不追溯。验证：对既有 pack 追加版本不被拒，对新包缺字段被拒。

## 2. 与 dry-run 一致

- [x] 2.1 `/api/packs/validate` dry-run 走同一 `collectPublishVerdict`，一次性报全缺字段。验证：dry-run 与真发布的 gate 结论一致。

## 3. 验收

- [~] 3.1 负例自证：155 在架 pack 里 16 个官方缺字段——dry-run 对其中一个应判红并点名缺字段；带全字段的官方 pack 判绿；社区作者判绿（0 误伤）。 （[~] 待活体 pack 数据：需部署环境 155 在架 pack 跑 dry-run；实现 33fda0dd6 已在 gitee/main）
- [~] 3.2 真机：官方账号发布一个缺字段的 pack 被拦并给出可读字段名；补齐后通过。附证据。 （[~] 待部署后 live：需官方账号发布缺字段 pack 验证拦截）
- [~] 3.3 盘点 16 个待补官方包清单（id + 缺字段）写入 change 备注，供作者补齐。 （[~] 待活体 pack 数据盘点后写入备注）
