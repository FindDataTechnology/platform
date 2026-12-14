// Token refresh policy (task 3.1's testable core): ONE silent exchange per
// auth failure, deduped across concurrent callers; rebind routes to pairing;
// a non-rebind failure is a blip — neither a token write nor routing.
// Kept free of react-native imports so node tests load it directly.

export interface RefreshOutcome {
  ok: boolean;
  rebind: boolean;
}

export interface SilentLoginResult {
  ok: boolean;
  token?: string;
  rebind?: boolean;
}

// Reconnect policy (task 1.1): mint a fresh token BEFORE the socket redials,
// so an over-night/foreground return never redials with a 12h-expired token.
// Only a winning refresh reconnects; a failed non-rebind refresh is a blip
// (no token write, no routing) and the next trigger retries.
export async function refreshThenReconnect(
  refreshOnce: () => Promise<RefreshOutcome>,
  reconnect: () => void,
): Promise<void> {
  const r = await refreshOnce();
  if (r.ok) reconnect();
}

export function createTokenRefresher(deps: {
  silentLogin: () => Promise<SilentLoginResult>;
  setToken: (token: string) => void;
  onRebind: () => void;
}) {
  let inFlight: Promise<RefreshOutcome> | null = null;
  return {
    refreshOnce(): Promise<RefreshOutcome> {
      if (!inFlight) {
        inFlight = deps
          .silentLogin()
          .then((r) => {
            if (r.ok && r.token) {
              deps.setToken(r.token);
              return { ok: true, rebind: false };
            }
            if (r.rebind) deps.onRebind();
            return { ok: false, rebind: Boolean(r.rebind) };
          })
          .catch(() => ({ ok: false, rebind: false }))
          .finally(() => {
            inFlight = null;
          });
      }
      return inFlight;
    },
  };
}
