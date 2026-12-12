// Browser-local BYOK store for the facet settings provider pane
// (openspec: facet-settings-surface D3).
//
// The credential lives in THIS browser's localStorage only: it rides each
// hosted-session request (`POST /api/session` body `provider`, validated
// server-side by facet/session-routes.js normalizeProvider) and never reaches
// a server store or a log. It is deliberately NOT synced with the CLI's
// ~/.facet/provider.json — different lifetimes (a browser profile vs a machine
// dotfile), different consumers (hosted turns vs local `facet chat`).
//
// Validation is the SAME pure rule the session client uses
// (normalizeByokProvider mirrors session-routes.js and the CLI's providerRun:
// wgk- caller keys refused, completeness required, http(s) baseUrl), so a
// provider that passes here passes there.

import { normalizeByokProvider, type ByokProvider, type ProviderApi } from "./conversation-client.ts";

const STORAGE_KEY = "facet.localProvider";

export type ProviderDraft = { baseUrl?: string; apiKey?: string; model?: string; api?: ProviderApi };

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // privacy modes can throw on access, not just on write
  }
}

/** The saved provider, or null. Garbage on disk reads as "not configured" —
 *  a half-written entry must never reach a request body. */
export function readLocalProvider(): ByokProvider | null {
  const store = storage();
  if (!store) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(store.getItem(STORAGE_KEY) ?? "null");
  } catch {
    return null;
  }
  const r = normalizeByokProvider(raw);
  return r.ok ? r.provider : null;
}

export type LocalProviderResult =
  | { ok: true; provider: ByokProvider }
  | { ok: false; code: string };

/** Merge a draft over the stored provider (the CLI's partial-write rule:
 *  first save needs baseUrl+apiKey, later saves may change one field) and
 *  validate with the shared rule. A rejected draft is never written. */
export function saveLocalProvider(draft: ProviderDraft): LocalProviderResult {
  const store = storage();
  if (!store) return { ok: false, code: "STORAGE_UNAVAILABLE" };
  const stored = readLocalProvider();
  const merged = {
    baseUrl: (draft.baseUrl ?? "").trim() || stored?.baseUrl,
    apiKey: (draft.apiKey ?? "").trim() || stored?.apiKey,
    model: (draft.model ?? "").trim() || stored?.model,
    ...(draft.api ? { api: draft.api } : stored?.api ? { api: stored.api } : {}),
  };
  const r = normalizeByokProvider(merged);
  if (!r.ok) return { ok: false, code: r.failure.code ?? "INVALID_PROVIDER" };
  store.setItem(STORAGE_KEY, JSON.stringify(r.provider));
  return { ok: true, provider: r.provider };
}

export function clearLocalProvider(): void {
  storage()?.removeItem(STORAGE_KEY);
}

/** Masked read-back — same shape as the CLI's maskKey (facet/cli/facet.js);
 *  the pane and the CLI never echo a full key. */
export function maskKey(key: string): string {
  if (!key) return "";
  return key.length <= 8 ? `${key.slice(0, 4)}…` : `${key.slice(0, 4)}…${key.slice(-4)}`;
}
