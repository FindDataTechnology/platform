// Server-address change policy, shared by the login page and the history
// drawer. A changed origin cannot use the old instance's identity: the caller
// must clear the token + recorded account email AND go through switchBase
// (which only closes/reboots — it does not clear identity). Skipping the clear
// sends the old origin's token to the new instance via authHeaders().

export interface ServerChange {
  kind: "switch" | "reconnect";
  // The caller MUST clearToken() + recordEmail("") when this is true.
  clearIdentity: boolean;
}

export interface ServerChangeDeps {
  setBaseUrl: (url: string) => void;
  clearToken: () => void;
  recordEmail: (email: string) => void;
}

export function serverChange(next: string, current: string): ServerChange {
  if (next !== current) return { kind: "switch", clearIdentity: true };
  return { kind: "reconnect", clearIdentity: false };
}

// Applies the identity-side effects of a change; returns null for empty input
// (callers keep their previous reconnect behavior).
export function applyServerChange(
  input: string,
  current: string,
  deps: ServerChangeDeps,
): ServerChange | null {
  const next = input.trim().replace(/\/+$/, "");
  if (!next) return null;
  const action = serverChange(next, current);
  if (action.clearIdentity) {
    deps.setBaseUrl(next);
    deps.clearToken();
    deps.recordEmail("");
  }
  return action;
}
