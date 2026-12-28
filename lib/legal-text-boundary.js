// ── 法律文本产物的边界声明（product-blueprints/serious-text.yaml us-st-not-legal-advice）──
//
// 边界第一条：「检索结果不是法律意见；引用前需人工复核」。
// 声明必须出现在机器可读的结果信封（检索 / 类案检索 / 导出 / 回访）与每种导出渲染格式里，
// 不能只写在文档页：
//   · disclaimer —— 声明全文（人类可读）
//   · boundary   —— 可机读字段：not_legal_advice / requires_human_review + disclaimer 全文
//
// 单独成模块是为了让 legal-text-caliber（检索信封）、legal-text-similar-case、
// legal-text-citation-export（导出产物）与 legal-text-citation-validity（回访产物）
// 共用同一份声明，避免多处文案漂移；同时不引入循环依赖。

export const DISCLAIMER = "检索结果不是法律意见；引用前需人工复核";

export const BOUNDARY = Object.freeze({
  not_legal_advice: true,
  requires_human_review: true,
  disclaimer: DISCLAIMER,
});

/** 返回一份可序列化的边界声明对象（调用方可安全修改副本）。 */
export function boundaryDeclaration() {
  return { ...BOUNDARY };
}

export default { DISCLAIMER, BOUNDARY, boundaryDeclaration };