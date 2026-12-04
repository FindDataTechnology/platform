// "保存并重连" decision for the history drawer (openspec:
// fix-mobile-auth-refresh-and-server-switch), matching the chat page's sibling
// switches: a changed origin cannot use the old instance's identity, so it
// must clear the token + account email AND go through switchBase (which only
// closes/reboots — it does not clear identity). A bare setBaseUrl + reconnect
// kept the old token and 401-looped against the new instance.

export interface ServerChange {
  kind: "switch" | "reconnect";
  // The caller MUST clearToken() + recordEmail("") when this is true.
  clearIdentity: boolean;
}

export function serverChange(next: string, current: string): ServerChange {
  if (next !== current) return { kind: "switch", clearIdentity: true };
  return { kind: "reconnect", clearIdentity: false };
}
