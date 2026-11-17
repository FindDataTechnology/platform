// 万星跨线副驾的宿主上下文（adopt-wanxing-copilot-in-paas 2.2/2.4）。
//
// 只做两件事：把「用户在哪个页面、看哪条线的板」递过去；路由变化时推一次。
// 不实现 identify()——壹座的身份是 forward_auth（代理头注入，浏览器无 ID token），
// 与万星 identify 契约不兼容；身份升级走万星自己的 popup 登录（design D4）。
//
// board line 塞进 `entity` 而不是新字段：万星协议里 entity 的语义就是「用户在看哪个
// 对象」，board 与 pack 都符合。不发明新字段，免得 loader 与 widget 两端又要各写一份。
import { useEffect } from "react";
import { useLocation } from "react-router-dom";

type CopilotApi = {
  context?: () => Record<string, unknown>;
  pushContext?: () => void;
};

/** /boards/<line> → line；其余路径 → null。 */
export function boardLineFromPath(pathname: string): string | null {
  const m = /^\/boards\/([^/?#]+)/.exec(pathname);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

export function WanxingCopilotHost() {
  const location = useLocation();
  const path = location.pathname + location.search;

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

  return null;
}
