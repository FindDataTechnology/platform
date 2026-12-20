// Card field declaration for the Facet face (`#/domains`).
//
// openspec/changes/domain-card-field-parity：官网 /domains、壹座 /domains、谦面
// #/domains 三面必须声明同一份卡片字段面。声明放在这个纯常量文件里（没有 JSX、
// 没有 TS 运行时语法），闸就可以用普通 Node 直接 `import()` 三份 `.ts` 做比对，
// 而不必先解析 `.tsx`。
//
// 本文件与 `web/src/lib/cardFields.ts` 逐字同口径，也与官网
// `fd-official-web/src/lib/cardFields.ts` 同字段；改一处必须三面同改。
//
// 字段 → 卡片落点（卡片内顺序 agent → tagline → screenshot → outcome）：
//   tagline    pick(tagline, tagline_en) 独立行
//   screenshot demo.screens[0]（无图时同高 h-28 虚线占位）
//   agent      demo.agent.name
//   outcome    dossier.outcomes[0]（缺失时回落 intro → tagline）

export const CARD_FIELDS = {
  tagline: true,
  screenshot: true,
  agent: true,
  outcome: true,
} as const;

/** 卡片字段面的类型；`as const` 后各值为字面量 `true`。 */
export type CardFields = typeof CARD_FIELDS;
