// Site copilot loader (unify-outward-conversation-windows §1.1).
//
// One line mounts a site's reception copilot: this component injects
// `${origin}/copilot.js`, which owns the postMessage handshake, identity
// delivery and intent dispatch. The host supplies only page context and an
// optional router: `navigate`/`location` are plain props, so mounting imposes
// no router, i18n or store dependency. Unbound/disabled windows inject nothing.
//
// `enabled={false}` retracts the mount without touching the binding record
// (line-reception-copilot「挂载与绑定分离」).

import { useEffect } from "react";

export interface SiteCopilotLocation {
  pathname: string;
  hash: string;
}

export interface SiteCopilotProps {
  /** Line id in the copilot binding table (e.g. 'zhesi'). */
  line: string;
  /** Line name shown to the agent (e.g. '哲思'). */
  lineName: string;
  /** Origin that serves /copilot.js; a trailing slash is tolerated. */
  origin: string;
  /** In-site path prefixes the copilot may navigate to; [] disables navigation. */
  navTargets?: readonly string[];
  /** Router-agnostic navigator, e.g. react-router's `navigate`. */
  navigate?: (to: string) => void;
  /** Router-agnostic current location; defaults to window.location. */
  location?: SiteCopilotLocation;
  /** Open the panel on first paint (default: collapsed launcher). */
  defaultOpen?: boolean;
  /** False removes the mount; the binding record is untouched. */
  enabled?: boolean;
}

type CopilotApi = {
  context?: () => Record<string, unknown>;
  intents?: Record<string, (arg: unknown) => unknown>;
  pushContext?: () => void;
  __loaderMounted?: boolean;
};

/** Only same-site path prefixes (matching a navTarget) or page anchors. */
function allowedTarget(to: string, targets: readonly string[]): boolean {
  if (to.startsWith("#") && !to.startsWith("//")) return true;
  if (!to.startsWith("/") || to.startsWith("//")) return false;
  return targets.some((t) => to === t || to.startsWith(`${t}/`) || to.startsWith(`${t}#`));
}

/** The shared copilot global, created on first use (assignment kept out of an
 *  expression so the linter sees a plain statement). */
function copilotGlobal(): CopilotApi {
  const w = window as unknown as { WanxingCopilot?: CopilotApi };
  w.WanxingCopilot ??= {};
  return w.WanxingCopilot;
}

export function SiteCopilot({
  line,
  lineName,
  origin,
  navTargets = [],
  navigate,
  location,
  defaultOpen = false,
  enabled = true,
}: SiteCopilotProps) {
  // A literal array in the dep list would re-register on every render.
  const navKey = navTargets.join("\n");
  const originBase = origin.replace(/\/+$/, "");

  useEffect(() => {
    if (!enabled) return;
    const here = location ?? { pathname: window.location.pathname, hash: window.location.hash };
    const page = `${here.pathname}${here.hash}`;
    const api: CopilotApi = copilotGlobal();
    api.context = () => ({ line: lineName, page });
    if (navKey) {
      const targets = navKey.split("\n");
      api.intents = {
        navigate: (arg: unknown) => {
          const to = String(arg ?? "");
          if (!allowedTarget(to, targets)) {
            throw new Error(`not allowed: navigate 只接受站内路径或锚点（${targets.join(" ")}）`);
          }
          if (to.startsWith("#")) {
            window.location.hash = to;
            return { message: `已跳转到 ${to}` };
          }
          if (navigate) navigate(to);
          else window.location.assign(to);
          return { message: `已导航到 ${to}` };
        },
      };
    }
    api.pushContext?.();
  }, [enabled, lineName, location, navigate, navKey]);

  useEffect(() => {
    if (!enabled) return;
    const api: CopilotApi = copilotGlobal();
    // One copilot per page: layout re-renders / StrictMode double mounts add no second copy.
    if (document.querySelector("iframe[data-wanxing-copilot]")) return;
    if (document.querySelector(`script[data-line="${line}"]`)) return;

    const script = document.createElement("script");
    script.src = `${originBase}/copilot.js`;
    script.async = true;
    script.setAttribute("data-line", line);
    script.setAttribute("data-open", defaultOpen ? "1" : "0");
    document.head.appendChild(script);

    return () => {
      document.querySelector("iframe[data-wanxing-copilot]")?.remove();
      script.remove();
      api.__loaderMounted = false;
      delete (window as unknown as { WanxingCopilot?: CopilotApi }).WanxingCopilot;
    };
  }, [enabled, line, originBase, defaultOpen]);

  return null; // The loader injects the widget; React renders no node.
}
