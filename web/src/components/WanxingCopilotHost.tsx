// 万星跨线副驾的宿主上下文（adopt-wanxing-copilot-in-paas 2.2/2.4）。
//
// 只做四件事：把「用户在哪个页面、看哪条线的板」递过去；路由变化时推一次；
// 按路由决定萬星 widget 是否在场（unify-yizuo-copilot-surface D1/D3）；
// 把收起态 iframe 的多余可点区域裁掉。
// 不实现 identify()——壹座的身份是 forward_auth（代理头注入，浏览器无 ID token），
// 与万星 identify 契约不兼容；身份升级走万星自己的 popup 登录（design D4）。
//
// board line 塞进 `entity` 而不是新字段：万星协议里 entity 的语义就是「用户在看哪个
// 对象」，board 与 pack 都符合。不发明新字段，免得 loader 与 widget 两端又要各写一份。
//
// 去重机制：`copilot.js` 把 iframe `appendChild` 到宿主 body，带
// `data-wanxing-copilot`——宿主天然拥有它，`style.display = "none"` 即可退场，
// 不需要给萬星加钩子、不需要跨仓发版。必须用 display 而不是 visibility/opacity：
// 收起态 iframe 只有 80px 高但仍是 position:fixed 的透明文档，会吃掉那一角的点击。
// loader 是 defer 且要先 fetch 绑定解析才 mount，所以还要观测新增节点。
//
// 2026-12-25：收起态 iframe 在 820px 下是 `x=400..820, y=920..1000` 的 420×80
// 透明热区（390px 下是满宽 390×80），整条都会拦截点击：`/knowledge` 的「创建」、
// `/apps` 的「打开 / 去连接」、toast 的「关闭」都被 elementFromPoint 命中 IFRAME。
// 修法不是隐藏圆钮，而是给收起态 iframe 加 `clip-path` 只保留右下角 64×64 圆钮区；
// 展开（height > 84）时撤掉裁剪。模态打开时整个隐藏（iframe z-index 2147483000
// 高于所有弹层），并释放页面底部的安全留白。
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import {
  COPILOT_FRAME_SELECTOR,
  ensureCopilotClipStyle,
  hasOpenAriaModal,
  SAFE_BOTTOM_VAR,
  syncCopilotFrameClip,
  syncCopilotFrames,
} from "@/lib/copilotDom";
import {
  shouldMountWanxingCopilot,
  shouldShowWanxingCopilot,
} from "@/lib/copilotSurfaces";

type CopilotApi = {
  context?: () => Record<string, unknown>;
  pushContext?: () => void;
};

/** /boards/<line> → line；其余路径 → null。 */
export function boardLineFromPath(pathname: string): string | null {
  const m = /^\/boards\/([^/?#]+)/.exec(pathname);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

function syncVisibility(mount: boolean): void {
  const show = shouldShowWanxingCopilot(mount, hasOpenAriaModal());
  syncCopilotFrames(show);
}

export function WanxingCopilotHost() {
  const location = useLocation();
  const path = location.pathname + location.search;
  const mount = shouldMountWanxingCopilot(location.pathname, location.search);

  useEffect(() => {
    const w = window as unknown as { WanxingCopilot?: CopilotApi };
    if (!w.WanxingCopilot) w.WanxingCopilot = {};
    const api = w.WanxingCopilot;
    api.context = () => {
      const line = boardLineFromPath(location.pathname);
      return {
        line: "壹座",
        page: path,
        ...(line ? { entity: line } : {}),
      };
    };
    // loader 已经在 ready 时取过一次 context；路由变了要主动推，否则 widget 的
    // 上下文栏会停在首次挂载的那一页。
    try {
      api.pushContext?.();
    } catch {
      /* loader 未挂载（未绑定/已暂停时不注入），忽略 */
    }
  }, [path, location.pathname]);

  // 显隐 + 裁剪：路由变化立即求值；观测晚到的 iframe 与模态层的挂载/卸载；
  // 展开/收起（height 80 ↔ 640）会改变 iframe 尺寸，用 ResizeObserver 跟着同步。
  useEffect(() => {
    ensureCopilotClipStyle();
    syncVisibility(mount);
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
      syncVisibility(mount);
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
  }, [mount]);

  return null;
}