/**
 * @deprecated Frozen old primitive (component-library-base-ui 5.2).
 * New code must use `@finddatatechnology/facet-components`; this file’s
 * destination is listed in docs/component-library-migration.md. Existing
 * imports only shrink — design-lint’s `frozen-old-primitive` rule refuses a new
 * `@/components/ui/*` import and names the offending file.
 *
 * 注：实现唯一在 @ds/atoms / @ds/blocks；本文件只保留 import 路径的转发层。
 */
// 实现唯一在 @ds/atoms；这层只保留 import 路径，页面零改动。
export * from "../../ds/atoms/file-input";
