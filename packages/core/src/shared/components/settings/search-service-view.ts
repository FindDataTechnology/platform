// Search-service card view models (facetize-settings-surface 3.2).
//
// These two bodies are the card's whole write contract, and both encode a rule
// that cannot be seen from the markup:
//
//   · G10 "blank means keep": an empty input is NOT a write of the empty string.
//     Only the explicit clear action sends `""`; leaving the field alone omits
//     the key so the server keeps the stored secret.
//   · G1 "密钥永不回显": neither body is ever seeded from a stored value, so no
//     secret can round-trip through the form.
//
// Pure so node --test pins them (scripts/test-layout-registry-agreement.mjs,
// "settings view models").

export type SharedClearTarget = "url" | "token" | null;

/** `PUT /api/websearch/user-key` body. `{}` means "leave the stored key alone". */
export function userKeySaveBody(rawKey: string, clearing: boolean): { key?: string } {
  if (clearing) return { key: "" };
  const key = rawKey.trim();
  return key ? { key } : {};
}

export interface SharedServiceDraft {
  url: string;
  token: string;
}

/** `PUT /api/websearch/config` body. Every field is optional on purpose: an
 *  omitted field is the server's cue to keep what it has. */
export function sharedServiceSaveBody(
  draft: SharedServiceDraft,
  stored: { url: string | null | undefined },
  clearing: SharedClearTarget = null,
): Record<string, string> {
  if (clearing === "url") return { url: "" };
  if (clearing === "token") return { token: "" };
  const body: Record<string, string> = {};
  const url = draft.url.trim();
  if (url !== (stored.url ?? "")) body.url = url;
  const token = draft.token.trim();
  if (token) body.token = token;
  return body;
}
