// 零依赖的 className 合并：模板不假设仓里有 clsx / tailwind-merge。
// 语义是「按顺序拼接、丢掉假值」——顺序即优先级，后写的 Tailwind 类由 CSS 顺序决定。
export type ClassValue = string | number | false | null | undefined
export function cn(...parts: ClassValue[]): string {
  return parts.filter((p) => typeof p === "string" && p.length > 0).join(" ")
}
