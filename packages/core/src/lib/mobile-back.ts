// What "back" means on a phone when there is no in-app stack to pop.
//
// Why this file exists (openspec: mobile-clients / S-mobile-shell-one-nav A2):
// "deep link into any inner page, press back — you return to where you were,
// not to the home root, and never to a white screen." On a cold start, a share
// card or a notification there IS no "where you were". Two failures showed up
// on the clients before this file:
//
//   • app: `control.tsx` and `facet-work.tsx` called `router.back()` straight —
//     with an empty stack expo-router has no GO_BACK handler, so the ‹ button
//     did nothing at all. A dead control is worse than a wrong one: the user
//     taps three times and concludes the app froze.
//   • miniapp: the fallback was re-typed at every call site (`reLaunch` to a
//     hand-picked URL, the shared header always falling back to chat), and a
//     tabBar ROOT (pages/projects) still drew a back chevron that jumped to
//     another tab.
//
// So the rule is declared once here, in three lines a test can pin:
//   1. there is a stack (>1 page)  → pop it; that is what "back" means;
//   2. landed directly on an inner page → go to its PARENT (declared below),
//      or to the primary entry it belongs to when it has none;
//   3. a primary-entry landing (a tab root) has NO back target at all — such
//      a screen must not render a back control in the first place.
//
// Web is deliberately not in the table: its inner pages link to an explicit
// parent route (never a bare history.back()), so a deep link already lands on
// a real page. The gate only enforces the two clients that need it.

import { MOBILE_ENTRIES } from "./mobile-entries";

export const MOBILE_BACK_SCHEMA = "mobile-back/1";

export type MobileBackClient = "miniapp" | "app";

/**
 * Where a secondary page lands when the stack is empty (deep link / cold
 * start / share card). Keys are normalized routes of THAT client:
 *   miniapp → "pages/control/index"
 *   app     → "control" (expo-router path without the leading slash; "" is "/")
 * A tab root must never appear as a key — it has no parent (see rule 3).
 */
export const MOBILE_BACK_PARENTS: Record<MobileBackClient, Record<string, string>> = {
  miniapp: {
    "pages/control/index": "pages/facet-work/index",
    // 第一梯队控制面（mobile-control-plane-tier1）：两页从控制面下钻，栈空时落回控制面。
    "pages/tide/index": "pages/control/index",
    "pages/abilities-board/index": "pages/control/index",
    // 第二梯队（mobile-control-plane-tier2）：协议/隐私与能力详情都从控制面进入，栈空回控制面。
    "pages/legal/terms/index": "pages/control/index",
    "pages/legal/privacy/index": "pages/control/index",
    "pages/ability-detail/index": "pages/control/index",
    "pages/resources/index": "pages/chat/index",
    "pages/command/index": "pages/chat/index",
    "pages/cron/index": "pages/chat/index",
    "pages/zhiyu/list/index": "pages/chat/index",
    "pages/zhiyu/room/index": "pages/zhiyu/list/index",
    "pages/share/index": "pages/chat/index",
    "pages/login/index": "pages/chat/index",
    "pages/bind-guide/index": "pages/chat/index",
  },
  app: {
    control: "resources",
    // 第一梯队控制面（mobile-control-plane-tier1）：两页从控制面下钻，栈空时落回控制面。
    tide: "control",
    "abilities-board": "control",
    // 第二梯队（mobile-control-plane-tier2）：能力详情从资源页/能力组合下钻（栈空回控制面），
    // 协议与隐私政策从资源页进入（栈空回资源页）。
    "ability-detail": "control",
    "legal/terms": "resources",
    "legal/privacy": "resources",
    settings: "",
    dispatch: "work",
    pair: "",
    share: "",
  },
};

export type MobileBackDecision =
  | { kind: "pop" }
  | { kind: "go"; target: string }
  | { kind: "none"; reason: "tab-root" };

/** Canonical form for comparison: no leading/trailing slash, trimmed. "/" → "". */
export function normalizeMobileRoute(route: string): string {
  return String(route ?? "")
    .trim()
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

/** Routes that ARE a primary-entry landing on this client (its tab roots). */
export function mobileTabRoots(client: MobileBackClient): string[] {
  return MOBILE_ENTRIES.filter((e) => e[client]?.ready).map((e) => normalizeMobileRoute(e[client].target));
}

export function isMobileTabRoot(client: MobileBackClient, route: string): boolean {
  return mobileTabRoots(client).includes(normalizeMobileRoute(route));
}

/** The primary entry a lost phone falls back to: the first ready entry (chat). */
export function mobileBackHome(client: MobileBackClient): string {
  const first = MOBILE_ENTRIES.find((e) => e[client]?.ready);
  return first ? normalizeMobileRoute(first[client].target) : "";
}

/**
 * Where `back` goes when the stack is empty. `null` ⇒ this route is a tab
 * root and the screen must not show a back control at all.
 */
export function mobileBackTarget(client: MobileBackClient, route: string): string | null {
  if (!(client in MOBILE_BACK_PARENTS)) return null;
  const r = normalizeMobileRoute(route);
  if (isMobileTabRoot(client, r)) return null;
  // Read the own string entry only: an inherited member (toString…) is not a route.
  const direct = MOBILE_BACK_PARENTS[client][r];
  if (typeof direct === "string") return normalizeMobileRoute(direct);
  return mobileBackHome(client);
}

/**
 * The whole back rule as a pure function.
 * `stackDepth` is the number of screens on the stack: 1 means "landed here
 * directly", >1 means "there is history to pop". The app has no depth number —
 * it passes 2 when `router.canGoBack()` and 1 otherwise.
 */
export function resolveMobileBack(client: MobileBackClient, route: string, stackDepth: number): MobileBackDecision {
  if (Number(stackDepth) > 1) return { kind: "pop" };
  const target = mobileBackTarget(client, route);
  if (target === null) return { kind: "none", reason: "tab-root" };
  return { kind: "go", target };
}
