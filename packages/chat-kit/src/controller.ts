// ConversationController — the seam a host injects into kit presentation.
//
// A kit component must never reach for a module singleton store. The host owns
// transport and identity; it exposes one controller and the kit renders from
// it. The shape is structurally compatible with
// `@finddatatechnology/fd-conversation-kit`'s controller (and its
// `createMemoryController`), so either fits without this package importing it.
import { useSyncExternalStore } from "react";

export type ConversationStatus = "idle" | "connecting" | "connected" | "disconnected";

export interface ConversationSnapshot {
  /** The host's turn list. Opened structurally; turn renderers type it. */
  turns: readonly unknown[];
  streaming: boolean;
  status: ConversationStatus;
}

export interface SendOptions {
  /** Host-page context delivered with this turn. */
  context?: unknown;
  /** Override the text sent to the model while keeping the visible text. */
  wireText?: string;
}

export interface ConversationController {
  getSnapshot(): ConversationSnapshot;
  subscribe(listener: () => void): () => void;
  send(text: string, opts?: SendOptions): void;
  stop(): void;
  retry(): void;
  loadEarlier?(): void | Promise<void>;
}

/** Subscribe a component to a controller's snapshot. No module state. */
export function useConversationSnapshot(controller: ConversationController): ConversationSnapshot {
  return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
}
