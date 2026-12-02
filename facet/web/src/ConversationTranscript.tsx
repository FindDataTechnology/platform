// 谦面 (facet) conversation presenter — openspec unify-conversation-surface 6.1.
//
// Facet has no conversation surface of its own (design: `onOpenChat={null}`);
// this is the seam a facet conversation view mounts when one exists. It renders
// through the SAME chat-kit turn components 壹座 uses, reached through the
// existing `@` alias — so a facet turn is structurally the one 壹座 turn, not a
// second bubble/card implementation.
//
// It is deliberately controller-driven, not store-driven: the host supplies the
// turns (a fake controller in the smoke), and facet never instantiates 壹座's
// chat store or wires identity/credit. No `zustand`/`useChatStore` import
// lives in facet code.
//
// shortcut: AssistantTurn/UserTurn still read the 壹座 store singleton
// internally for toggle/pending state; task 2.7 moves that behind the
// ConversationController. Until then this presenter renders history/resolved
// turns honestly — it does not drive live session state.
import { AssistantTurn } from "@/components/chat-kit/AssistantTurn";
import { UserTurn } from "@/components/chat-kit/UserTurn";
import type { Turn } from "@platform/core";

/** What a facet host injects. A fake implementation drives the smoke test. */
export interface FacetConversationController {
  turns: Turn[];
}

export function ConversationTranscript({ controller }: { controller: FacetConversationController }) {
  return (
    <div data-testid="facet-conversation" className="mx-auto flex max-w-4xl flex-col gap-6">
      {controller.turns.map((turn) =>
        turn.role === "user" ? (
          <UserTurn key={turn.id} text={turn.text} />
        ) : (
          <AssistantTurn key={turn.id} turn={turn} />
        ),
      )}
    </div>
  );
}
