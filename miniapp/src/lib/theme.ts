// 运行时可解析的颜色（S-mobile-locale-and-type A2，第二轮）。
//
// 为什么需要这个文件，而不是全部走 `var(--mp-*)`：WXSS 里的变量只在类选择器
// 里可靠，而本仓有两处颜色不在 WXSS 里——
//   ① Taro 的内联 style（`style={{ color: … }}`）：页面里散着几十处，
//      真机上 `var()` 在 style 属性里的支持并不可靠，颜色失效会退回继承色；
//   ② canvas 2D：`ctx.setFillStyle()` 拿的就是字面 hex，CSS 变量根本不参与。
// 所以这两处必须有一份「JS 能读到的颜色」，按当前系统配色给值。
//
// 它不是第二张颜色表：值逐字来自 scripts/miniapp-theme-tokens.mjs，门第十节
// 逐项比对（`MP_RUNTIME_PALETTE` 的每个 token 两半都要与表相同）。表的职责是
// 「决定颜色」，这里的职责只是「让 JS 读得到」。
//
// 配色跟着系统走：`Taro.getSystemInfoSync().theme` 是微信给的那一个答案，
// 不另做开关；系统切换时微信会发 onThemeChange，订阅者重画。

import { useEffect, useState } from "react";
import Taro from "@tarojs/taro";

export type Scheme = "light" | "dark";

/** token → 两半的字面值。键必须是 token 表里存在的 token（门会核）。 */
export const MP_RUNTIME_PALETTE: Record<string, { light: string; dark: string }> = {
  "--mp-ink-0": { light: "#1f2937", dark: "#dfe4ec" },
  "--mp-ink-2": { light: "#374151", dark: "#c9d0db" },
  "--mp-ink-slate": { light: "#334155", dark: "#c3cbd8" },
  "--mp-muted": { light: "#6b7280", dark: "#98a1ae" },
  "--mp-muted-slate": { light: "#64748b", dark: "#9aa4b2" },
  "--mp-placeholder-ink": { light: "#999999", dark: "#8b94a1" },
  "--mp-paper-4": { light: "#f1f5f9", dark: "#1d2027" },
  "--mp-line-2": { light: "#d1d5db", dark: "#3b4350" },
  "--mp-primary": { light: "#2563eb", dark: "#7ea6ff" },
  "--mp-primary-fill": { light: "#2563eb", dark: "#2563eb" },
  "--mp-primary-foreground": { light: "#ffffff", dark: "#ffffff" },
  "--mp-tint-indigo": { light: "#eef2ff", dark: "#1c2233" },
  "--mp-tint-blue": { light: "#dbeafe", dark: "#1b2839" },
  "--mp-accent-indigo": { light: "#4f46e5", dark: "#a5b4fc" },
  "--mp-accent-indigo-ink": { light: "#3730a3", dark: "#c7d2fe" },
  "--mp-danger": { light: "#dc2626", dark: "#ff8f8a" },
  "--mp-danger-fill": { light: "#dc2626", dark: "#dc2626" },
  "--mp-danger-press": { light: "#b91c1c", dark: "#ff7772" },
  "--mp-danger-bg": { light: "#fef2f2", dark: "#2b1a1a" },
  "--mp-alert-ink": { light: "#c0392b", dark: "#ff9b93" },
  "--mp-note-warn": { light: "#8a6d3b", dark: "#e0bd7a" },
  "--mp-note-info": { light: "#31708e", dark: "#8fb8cc" },
  "--mp-warn-ink-2": { light: "#a15c00", dark: "#f0c07a" },
  "--mp-chart-axis": { light: "#d1d5db", dark: "#3b4350" },
  "--mp-chart-tick": { light: "#9ca3af", dark: "#8b94a1" },
};

/* 图表的系列色两半相同且是有意的：它们是饱和色相，压在浅底和深底上都分得开，
 * 需要跟着翻的是坐标轴/刻度/标签这种「比底色亮一点/暗一点」的颜色。 */
export const MP_SERIES_COLORS = ["#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4"];

/* 下标越界时的兜底（TS 的 noUncheckedIndexedAccess 让 SERIES_COLORS[i] 可能为空）。
 * 放在这里而不是 chart 里：系列色的唯一来源就是上面那一行。 */
export const MP_SERIES_FALLBACK = "#3b82f6";

type ThemeCapable = {
  onThemeChange?: (cb: (res: { theme?: string }) => void) => void;
  offThemeChange?: (cb: (res: { theme?: string }) => void) => void;
};

function themeApi(): ThemeCapable {
  return Taro as unknown as ThemeCapable;
}

/** 当前系统配色。读不到（旧基础库）按浅色——宁可白，不要用深色去猜。 */
export function currentScheme(): Scheme {
  try {
    const info = Taro.getSystemInfoSync() as { theme?: string };
    return info.theme === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

/** token → 当前配色下的字面值；token 不在表里直接抛（拼错不该静默变透明）。 */
export function color(token: string, scheme: Scheme = currentScheme()): string {
  const entry = MP_RUNTIME_PALETTE[token];
  if (!entry) throw new Error(`unknown theme token: ${token}`);
  return scheme === "dark" ? entry.dark : entry.light;
}

/** 系统配色变更订阅。旧基础库没有这个回调时返回一个什么都不做的取消函数。 */
export function watchScheme(cb: (scheme: Scheme) => void): () => void {
  const api = themeApi();
  if (typeof api.onThemeChange !== "function") return () => {};
  const handler = (res: { theme?: string }) => cb(res.theme === "dark" ? "dark" : "light");
  api.onThemeChange(handler);
  return () => {
    if (typeof api.offThemeChange === "function") api.offThemeChange(handler);
  };
}

/** 系统配色 + 变更订阅。没装微信回调的旧基础库只拿首次的值。 */
export function useScheme(): Scheme {
  const [scheme, setScheme] = useState<Scheme>(currentScheme);
  useEffect(() => watchScheme(setScheme), []);
  return scheme;
}

/** 组件里最常用的一步：拿配色 + 取色函数。 */
export function usePalette(): { scheme: Scheme; c: (token: string) => string } {
  const scheme = useScheme();
  return { scheme, c: (token: string) => color(token, scheme) };
}
