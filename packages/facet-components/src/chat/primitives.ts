/**
 * Chat-kit primitives re-export — hosts import chat primitives through the FD
 * adapter instead of the upstream package, so the one decision in
 * `docs/tide/decisions/ai-surface.md` (chat-kit is the chosen renderer) has a
 * single switch point. `<ChatSurface>` adds the contract rules on top.
 */
export * from "@finddatatechnology/chat-kit";
