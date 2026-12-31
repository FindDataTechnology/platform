// The native app's adapter over the kernel back rule (mobile-back.ts).
//
// expo-router's `router.back()` is a no-op when the stack is empty (cold start
// from a share link / notification / `yizuo://` deep link): there is no
// GO_BACK handler, the ‹ button does nothing and the screen looks frozen.
// `router.canGoBack()` is the honest predicate, and the kernel decides where a
// stackless back lands — this file only performs it.
//
// No screen may call `router.back()` directly any more; the parity gate fails
// the build when one does.

import { resolveMobileBack } from "@platform/core";

/**
 * The slice of expo-router's ImperativeRouter this adapter needs. Structural
 * so route files pass their `useRouter()` value straight in, and tests pass a
 * plain object. `replace` is typed `never`-taking because expo-router's Href
 * is a template-literal union; the adapter builds the string itself from the
 * kernel's normalized target.
 */
export interface BackRouter {
  canGoBack: () => boolean;
  back: () => void;
  replace: (href: never) => void;
}

/**
 * Back, or — when there is no stack — land on the kernel's parent for this
 * route. Returns false when the route IS a tab root (nothing to go back to;
 * such a screen must not render a back control at all).
 */
export function appSafeBack(router: BackRouter, pathname: string): boolean {
  const decision = resolveMobileBack("app", pathname, router.canGoBack() ? 2 : 1);
  if (decision.kind === "pop") {
    router.back();
    return true;
  }
  if (decision.kind === "none") return false;
  router.replace(`/${decision.target}` as never);
  return true;
}
