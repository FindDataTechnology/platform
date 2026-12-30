// Store→controller adapter for the in-tree AssistantTurn
// (unify-outward-conversation-windows §1.2). 壹座's store stays the source of
// truth; the package renders from an injected ConversationController, never a
// store. This pure projection lets the package own the turn chrome while the
// host keeps its own Markdown and error card via renderBlock.
import type {
  ConversationController,
  ConversationStatus,
} from "@finddatatechnology/facet-components/chat/primitives";

export interface AssistantTurnStoreBlock {
  kind: string;
  text?: string;
  message?: string;
}

export interface AssistantTurnStoreView {
  turn: {
    id?: string;
    blocks: readonly AssistantTurnStoreBlock[];
    streaming?: boolean;
    interrupted?: boolean;
    connectionLost?: boolean;
  };
  status: string;
}

const CONVERSATION_STATUSES: ReadonlySet<string> = new Set([
  "idle",
  "connecting",
  "connected",
  "disconnected",
]);

function toConversationStatus(status: string): ConversationStatus {
  return CONVERSATION_STATUSES.has(status) ? (status as ConversationStatus) : "connected";
}

// Text/error blocks are renamed so the package delegates them to the host's
// renderBlock: 壹座 keeps Markdown and its credential-CTA error card. The index
// still addresses the original turn's block verbatim.
function projectBlock(block: AssistantTurnStoreBlock): AssistantTurnStoreBlock {
  if (block.kind === "text") return { kind: "host-text", text: block.text };
  if (block.kind === "error") return { kind: "host-error", message: block.message };
  return { kind: block.kind, text: block.text, message: block.message };
}

export function toAssistantTurnController(view: AssistantTurnStoreView): ConversationController {
  const snapshot = {
    turns: [
      {
        id: view.turn.id,
        blocks: view.turn.blocks.map(projectBlock),
        streaming: view.turn.streaming,
        interrupted: view.turn.interrupted,
        connectionLost: view.turn.connectionLost,
      },
    ],
    streaming: !!view.turn.streaming,
    status: toConversationStatus(view.status),
  };
  // One turn per render: the host re-renders the turn, so this is a stable
  // single snapshot that needs no subscription of its own.
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    send() {},
    stop() {},
    retry() {},
  };
}
