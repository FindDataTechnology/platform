// 待办裁决选项的取值规则,与 web InboxPage 同一顺序:用户选择 > 服务端推荐 >
// 第一个选项。web 与小程序共用这条链,分歧只允许在渲染控件上。

export interface ChoiceItem {
  recommendation?: string | null;
  options?: { value: string; label: string }[];
}

export function resolveChoice(item: ChoiceItem, selected?: string | null): string {
  return selected ?? item.recommendation ?? item.options?.[0]?.value ?? "";
}
