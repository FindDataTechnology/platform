// Facet 本地壳同样在 index.html 加载了万星 copilot.js：它注入的 iframe 与云端
// 宿主面对的是同一个问题（web/src/components/WanxingCopilotHost.tsx）。
// DOM 侧同步共用 @/lib/copilotDom；这里只补 facet 自己的路由/浮层判断：
//   - 收起态 iframe 裁到右下角 64×64 圆钮，别让整条透明热区吃掉底部点击；
//   - aria-modal 弹层打开时整个隐藏（iframe z-index 高于所有弹层）；
//   - ACP 上下文面板（窄屏是全屏 aside、桌面是右侧 dock，均非 aria-modal）
//     打开时也隐藏，否则右下角圆钮会盖住面板底部的“打开 Context 检查器”按钮。
import { useEffect } from "react";
import {
  COPILOT_FRAME_SELECTOR,
  ensureCopilotClipStyle,
  hasOpenAriaModal,
  SAFE_BOTTOM_VAR,
  syncCopilotFrameClip,
  syncCopilotFrames,
} from "@platform/core/shared/lib/copilotDom";

function acpContextPanelOpen(): boolean {
  const panel = document.querySelector<HTMLElement>('[data-testid="acp-context-panel"]');
  return !!panel && panel.getClientRects().length > 0;
}

export function CopilotHost() {
  useEffect(() => {
    ensureCopilotClipStyle();
    const sync = () => syncCopilotFrames(!hasOpenAriaModal() && !acpContextPanelOpen());
    sync();
    const observed = new WeakSet<Element>();
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target instanceof HTMLIFrameElement) syncCopilotFrameClip(entry.target);
      }
    });
    const observeFrames = () => {
      for (const frame of document.querySelectorAll<HTMLIFrameElement>(COPILOT_FRAME_SELECTOR)) {
        if (observed.has(frame)) continue;
        observed.add(frame);
        resizeObserver.observe(frame);
        syncCopilotFrameClip(frame);
      }
    };
    observeFrames();
    const observer = new MutationObserver(() => {
      sync();
      observeFrames();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-modal", "aria-hidden", "hidden"],
    });
    return () => {
      observer.disconnect();
      resizeObserver.disconnect();
      document.documentElement.style.removeProperty(SAFE_BOTTOM_VAR);
    };
  }, []);

  return null;
}
