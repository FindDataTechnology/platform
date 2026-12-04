// "保存并重连" decision for the history drawer (openspec:
// fix-mobile-auth-refresh-and-server-switch), matching the login page: a
// changed origin invalidates the stored token, so it must go through
// switchBase (reset identity + fresh auth probe) — a bare setBaseUrl +
// reconnect keeps the old instance's token and 401-loops against the new one.

export type ServerChangeAction = "switch" | "reconnect";

export function serverChangeAction(next: string, current: string): ServerChangeAction {
  return next !== current ? "switch" : "reconnect";
}
