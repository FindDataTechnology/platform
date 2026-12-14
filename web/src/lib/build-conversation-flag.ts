// Deploy switch for the conversation-shaped build surface
// (conversational-build-and-trial 1.4). Read once at module scope: a build is
// served with one shape, never half of each.
//
//   unset / "1"  → BuildConversation (the new grammar; default on)
//   "0"          → the old AiDraftOverlay (the fallback path, and the rollback)
//
// The fallback is not dead code: it is the rollback. Removing it is a separate
// decision recorded in the change, not a drive-by cleanup.
export function buildConversationEnabled(raw?: string): boolean {
  const v = raw ?? (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_BUILD_CONVERSATION;
  return String(v ?? "1").trim() !== "0";
}
