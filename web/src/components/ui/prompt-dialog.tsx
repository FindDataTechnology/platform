/**
 * @deprecated Frozen old primitive (component-library-base-ui 5.2).
 * New code must use `@finddatatechnology/facet-components`; this file’s
 * destination is listed in docs/component-library-migration.md. Existing
 * imports only shrink — design-lint’s `frozen-old-primitive` rule refuses a new
 * `@/components/ui/*` import and names the offending file.
 *
 * 注：实现唯一在 @ds/atoms / @ds/blocks；本文件只保留 import 路径的转发层。
 */
// 实现只有一份：@ds/blocks（ds/blocks/prompt-dialog.tsx）。本文件是**宿主适配层**。
//
// 组件库不拥有字符串，所以 blocks 的 usePromptDialog 要求必填 labels；这一层负责把
// 本仓的 i18n 文案注进去，于是调用点仍然是 `usePromptDialog()`，签名一字未变。
import { useTranslation } from "react-i18next"
import { usePromptDialog as useBlocksPrompt } from "@ds/blocks/prompt-dialog"

export type { PromptOptions, PromptLabels } from "@ds/blocks/prompt-dialog"

export function usePromptDialog() {
  const { t } = useTranslation()
  return useBlocksPrompt({ confirm: t("common.confirm"), cancel: t("common.cancel") })
}
