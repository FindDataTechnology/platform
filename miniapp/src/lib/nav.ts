// The mini-program's adapter over the kernel back rule (mobile-back.ts).
//
// Two WeChat facts shape this file:
//   • `Taro.navigateBack()` FAILS (silently, unless a fail callback is given)
//     when the page was opened directly — from a share card, a QR code, or a
//     subscription message. The page stack then has length 1 and there is
//     nothing to pop.
//   • opening a tabBar page needs `switchTab`; anything else needs `reLaunch`.
//
// Before this file that pair was re-typed at every call site with a hand-picked
// fallback URL, and the shared header always fell back to chat even from a
// page whose parent was something else. Now the kernel decides the landing
// (parent of the route, else the primary chat entry) and this file only
// performs it. Raw `Taro.navigateBack` outside this file must carry its own
// `fail:` — the parity gate checks that.

import Taro from "@tarojs/taro";
import { isMobileTabRoot, resolveMobileBack } from "@platform/core";

/** Open a normalized kernel target ("pages/x/index"), honouring tabBar rules. */
export function openMiniappRoute(target: string): void {
  const path = String(target ?? "").replace(/^\/+/, "");
  if (!path) return;
  const url = `/${path}`;
  if (isMobileTabRoot("miniapp", path)) {
    void Taro.switchTab({ url });
    return;
  }
  void Taro.reLaunch({ url });
}

/**
 * Pop when there is history; otherwise land on the kernel's target for this
 * page. `route`/`depth` default to the live page stack, and are parameters so
 * the decision can be tested without WeChat.
 */
export function safeBack(
  opts: { route?: string; depth?: number; open?: (target: string) => void } = {},
): "pop" | "go" | "none" {
  const stack = opts.depth === undefined || opts.route === undefined ? Taro.getCurrentPages() : null;
  const depth = opts.depth ?? stack?.length ?? 1;
  const top = stack ? (stack[stack.length - 1] as { route?: string } | undefined) : undefined;
  const route = opts.route ?? top?.route ?? "";
  const decision = resolveMobileBack("miniapp", route, depth);
  if (decision.kind === "pop") {
    Taro.navigateBack();
    return "pop";
  }
  if (decision.kind === "none") return "none";
  (opts.open ?? openMiniappRoute)(decision.target);
  return "go";
}
