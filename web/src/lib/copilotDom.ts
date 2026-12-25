// 萬星副驾 iframe 的 DOM 侧同步（单一实现，云端 web 与本地 facet/web 共用）。
//
// 收起态 iframe 不是「一枚圆钮」，而是一块透明的 420×80（窄屏 100vw×80）文档，
// 会吃掉整条底部区域的点击；而萬星 iframe 的 z-index 是 2147483000，高于应用里
// 任何 dialog / sheet。因此需要两件事：
//   1. 收起态用 clip-path 只保留右下角 64×64 圆钮区，展开后撤掉裁剪；
//   2. 模态层打开时整个 iframe display:none 并释放页面底部安全留白。
import { isCopilotFrameCollapsed } from "./copilotSurfaces";

export const COPILOT_FRAME_SELECTOR = "iframe[data-wanxing-copilot]";
const CLIP_ATTR = "data-facet-clip";
const CLIP_CORNER_PX = 64;
const CLIP_STYLE_ID = "facet-wanxing-copilot-clip";
export const SAFE_BOTTOM_VAR = "--facet-copilot-safe-bottom";
const SAFE_BOTTOM_PX = "72px";

export function ensureCopilotClipStyle(): void {
  if (document.getElementById(CLIP_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = CLIP_STYLE_ID;
  style.textContent =
    `iframe[data-wanxing-copilot][${CLIP_ATTR}="collapsed"]{` +
    `clip-path:inset(calc(100% - ${CLIP_CORNER_PX}px) 0 0 calc(100% - ${CLIP_CORNER_PX}px));}`;
  document.head.appendChild(style);
}

/** 把收起态 iframe 的可交互区裁到右下角圆钮；展开后必须还原，否则面板被裁。 */
export function syncCopilotFrameClip(frame: HTMLIFrameElement): void {
  const collapsed = isCopilotFrameCollapsed(frame.getBoundingClientRect().height);
  const current = frame.getAttribute(CLIP_ATTR);
  const next = collapsed ? "collapsed" : null;
  if (current === next) return;
  if (next) frame.setAttribute(CLIP_ATTR, next);
  else frame.removeAttribute(CLIP_ATTR);
}

/** 是否有打开的模态层（aria-modal="true" 且真实可见）。 */
export function hasOpenAriaModal(): boolean {
  for (const el of document.querySelectorAll<HTMLElement>('[aria-modal="true"]')) {
    if (el.hidden || el.getAttribute("aria-hidden") === "true") continue;
    if (el.getClientRects().length === 0) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    return true;
  }
  return false;
}

/** 按当前显隐状态同步萬星 widget 的 display、裁剪与页面底部安全留白。 */
export function syncCopilotFrames(show: boolean): void {
  for (const frame of document.querySelectorAll<HTMLIFrameElement>(COPILOT_FRAME_SELECTOR)) {
    const nextDisplay = show ? "" : "none";
    if (frame.style.display !== nextDisplay) frame.style.display = nextDisplay;
    syncCopilotFrameClip(frame);
  }
  const root = document.documentElement;
  if (show) {
    if (root.style.getPropertyValue(SAFE_BOTTOM_VAR) !== SAFE_BOTTOM_PX) {
      root.style.setProperty(SAFE_BOTTOM_VAR, SAFE_BOTTOM_PX);
    }
  } else if (root.style.getPropertyValue(SAFE_BOTTOM_VAR) !== "0px") {
    root.style.setProperty(SAFE_BOTTOM_VAR, "0px");
  }
}
