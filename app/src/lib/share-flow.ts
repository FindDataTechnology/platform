// Session-share orchestration for the history drawer
// (openspec: wire-app-session-sharing).
//
// The component renders; this module owns the transitions. The server is the
// only authority: a revoke lands locally only after the DELETE was confirmed,
// a failed create adds nothing (no optimistic row), and a refresh that fails
// keeps the last good list (design D3 — failures are reported, never painted
// over). Everything here is dependency-free so `node --test` can import the
// TS source directly.

/** Structural mirror of @platform/core's ShareInfo (kept local so the pure
 * tests need no package resolution). */
export interface ShareInfoLike {
  token: string;
  sessionId: string;
  title: string;
  createdAt: number;
  expiresAt?: number | null;
}

export interface ShareListState {
  /** null = never loaded; the group stays quiet until a fetch answers. */
  shares: ShareInfoLike[] | null;
  /** Tokens with a revoke in flight; rows keep rendering, buttons disable. */
  pending: string[];
  /** The last fetch failed: the list (if any) is stale, never invented. */
  failed: boolean;
}

export const EMPTY_SHARE_STATE: ShareListState = { shares: null, pending: [], failed: false };

export type ShareEvent =
  | { type: "loaded"; shares: ShareInfoLike[] }
  | { type: "loadFailed" }
  | { type: "created"; share: ShareInfoLike }
  | { type: "revokeStarted"; token: string }
  | { type: "revokeConfirmed"; token: string }
  | { type: "revokeFailed"; token: string };

/**
 * Pure state transitions. `loaded` adopts the server's set (the server knows
 * revoked/expired shares; the client must not resurrect them), `revokeStarted`
 * intentionally does NOT remove the row — removal only on `revokeConfirmed`.
 */
export function reduceShares(state: ShareListState, event: ShareEvent): ShareListState {
  switch (event.type) {
    case "loaded": {
      const seen = new Set<string>();
      const shares: ShareInfoLike[] = [];
      for (const share of event.shares) {
        if (seen.has(share.token)) continue;
        seen.add(share.token);
        shares.push(share);
      }
      // A pending revoke survives only while the token is still listed.
      return { shares, pending: state.pending.filter((token) => seen.has(token)), failed: false };
    }
    case "loadFailed":
      // Offline / upstream error: the last good list stays on screen.
      return { ...state, failed: true };
    case "created": {
      const base = state.shares ?? [];
      return {
        shares: [event.share, ...base.filter((share) => share.token !== event.share.token)],
        pending: state.pending,
        failed: state.failed,
      };
    }
    case "revokeStarted":
      return state.pending.includes(event.token)
        ? state
        : { ...state, pending: [...state.pending, event.token] };
    case "revokeConfirmed":
      return {
        shares: state.shares ? state.shares.filter((share) => share.token !== event.token) : state.shares,
        pending: state.pending.filter((token) => token !== event.token),
        failed: state.failed,
      };
    case "revokeFailed":
      // Keep the row; only the in-flight marker clears.
      return { ...state, pending: state.pending.filter((token) => token !== event.token) };
  }
}

/**
 * The gateway answers with a root-relative url ("/share/<token>"); a copied
 * link must be absolute to be pasteable, so resolve it against the paired
 * instance. Already-absolute urls pass through untouched.
 */
export function absoluteShareUrl(url: string, baseUrl: string | null | undefined): string {
  if (/^https?:\/\//i.test(url)) return url;
  const origin = (baseUrl ?? "").replace(/\/+$/, "");
  if (!origin) return url;
  return origin + (url.startsWith("/") ? url : `/${url}`);
}

export interface ShareApi {
  createShare(sessionId: string): Promise<{ token: string; url: string }>;
  listShares(): Promise<ShareInfoLike[]>;
  revokeShare(token: string): Promise<void>;
}

/** User-facing strings stay with the i18n layer; the flow only fills them. */
export interface ShareMessages {
  copied(url: string): string;
  createFailed(reason: string): string;
  copyFailed(url: string): string;
  loadFailed(reason: string): string;
  revoked(): string;
  revokeFailed(reason: string): string;
}

export type ShareNotifyTone = "ok" | "error";

export interface ShareFlowOptions {
  api: ShareApi;
  /** Base URL of the paired instance, read at call time. */
  origin(): string | null;
  copyLink(url: string): Promise<void>;
  messages: ShareMessages;
  notify(message: string, tone: ShareNotifyTone): void;
  dispatch(event: ShareEvent): void;
  now?(): number;
}

export interface ShareFlow {
  /** Create → copy → record. Returns false when the create call failed. */
  share(session: { id: string; title?: string }): Promise<boolean>;
  refresh(quiet?: boolean): Promise<void>;
  revoke(token: string): Promise<void>;
}

function reasonOf(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  const text = String(err ?? "").trim();
  return text || "unknown error";
}

export function createShareFlow(options: ShareFlowOptions): ShareFlow {
  const now = options.now ?? Date.now;

  return {
    async share(session) {
      let created: { token: string; url: string };
      try {
        created = await options.api.createShare(session.id);
      } catch (err) {
        options.notify(options.messages.createFailed(reasonOf(err)), "error");
        return false;
      }

      // The token exists server-side now: record it even if the clipboard
      // write is the failing half (a share the user cannot see is worse).
      options.dispatch({
        type: "created",
        share: { token: created.token, sessionId: session.id, title: session.title ?? "", createdAt: now() },
      });

      const url = absoluteShareUrl(created.url, options.origin());
      try {
        await options.copyLink(url);
        options.notify(options.messages.copied(url), "ok");
      } catch {
        options.notify(options.messages.copyFailed(url), "error");
      }
      return true;
    },

    async refresh(quiet = false) {
      try {
        const shares = await options.api.listShares();
        options.dispatch({ type: "loaded", shares });
      } catch (err) {
        options.dispatch({ type: "loadFailed" });
        if (!quiet) options.notify(options.messages.loadFailed(reasonOf(err)), "error");
      }
    },

    async revoke(token) {
      options.dispatch({ type: "revokeStarted", token });
      try {
        await options.api.revokeShare(token);
        options.dispatch({ type: "revokeConfirmed", token });
        options.notify(options.messages.revoked(), "ok");
      } catch (err) {
        options.dispatch({ type: "revokeFailed", token });
        options.notify(options.messages.revokeFailed(reasonOf(err)), "error");
      }
    },
  };
}
