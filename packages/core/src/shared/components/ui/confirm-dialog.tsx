/**
 * @deprecated Frozen old primitive (component-library-base-ui 5.2).
 * New code must use `@finddatatechnology/facet-components`; this file’s
 * destination is listed in docs/component-library-migration.md. Existing
 * imports only shrink — design-lint’s `frozen-old-primitive` rule refuses a new
 * `@/components/ui/*` import and names the offending file.
 *
 * 注：实现唯一在 @ds/atoms / @ds/blocks；本文件只保留 import 路径的转发层。
 */
// 实现只有一份：@ds/blocks（ds/blocks/confirm-dialog.tsx）。本文件只做转发，不要再写实现。
export * from "../../ds/blocks/confirm-dialog";
