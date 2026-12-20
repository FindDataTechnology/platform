// Deploy switch for the shared conversation shells (unify-conversation-surface
// 3.2/3.4). Default OFF: the existing page/dock keeps its own structure until
// the kit path has parity. Read once at module scope so one build has one
// shape, never half of each.
//
//   unset / "0" / anything else  → old structure (the fallback and rollback)
//   "1" / "on"                   → ConversationShell path
export function chatKitEnabled(raw?: string): boolean {
  const v = String(
    raw ?? (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_CHAT_KIT ?? "",
  ).trim();
  return v === "1" || v === "on";
}

// Render-component switch (unify-outward-conversation-windows §1.2). Separate
// from VITE_CHAT_KIT (shell layout). Default OFF: 壹座 keeps its store-bound
// components; "1"/"on" routes the same surface through the published
// @finddatatechnology/chat-kit primitives behind the store→props adapter.
export function chatKitComponentsEnabled(raw?: string): boolean {
  const v = String(
    raw ?? (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_CHAT_KIT_COMPONENTS ?? "",
  ).trim();
  return v === "1" || v === "on";
}
