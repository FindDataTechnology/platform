// AssistantTurn — a turn rendered from an INJECTED controller, never a store.
//
// Mirrors 壹座's `web/src/components/chat-kit/AssistantTurn.tsx` for the parts
// the kit owns: the text/error blocks and the turn's transient state
// (streaming placeholder, connection-lost wording, interrupted marker). The
// two host-store reads in that component are injected here instead:
//   - `connStatus` → `snapshot.status` from the controller;
//   - `toggleBlock` → the host's own `renderBlock` (it owns machinery state).
// Machinery/actions/voice/usage stay host-side; this is the presentation seam.
import { Fragment, type ReactNode } from "react";
import { MessageBubble } from "./MessageBubble.js";
import { useConversationSnapshot, type ConversationController } from "./controller.js";

/** The slice of a turn this component renders. Opened structurally: hosts may
 *  carry more (usage, retry, alt text) without the kit knowing about it. */
export interface TurnBlockLike {
  kind: string;
  text?: string;
  message?: string;
}

export interface TurnLike {
  id?: string;
  blocks?: readonly TurnBlockLike[];
  streaming?: boolean;
  interrupted?: boolean;
  connectionLost?: boolean;
}

export interface AssistantTurnLabels {
  thinking: string;
  connectionLost: string;
  resumedLag: string;
  interrupted: string;
}

const DEFAULT_LABELS: AssistantTurnLabels = {
  thinking: "Thinking…",
  connectionLost: "Connection lost — resuming when it reconnects",
  resumedLag: "Reconnected — the tail may lag until the next event",
  interrupted: "Response interrupted",
};

export interface AssistantTurnProps {
  controller: ConversationController;
  /** Which snapshot turn to render. Defaults to the last one. */
  turnIndex?: number;
  assistantName?: string;
  /** Host content for non-text/error blocks (thinking, tool, skill, …). It
   *  closes over the host's own toggle state, replacing `toggleBlock`. */
  renderBlock?: (block: TurnBlockLike, index: number) => ReactNode;
  labels?: Partial<AssistantTurnLabels>;
  className?: string;
}

export function AssistantTurn({
  controller,
  turnIndex,
  assistantName,
  renderBlock,
  labels,
  className = "",
}: AssistantTurnProps) {
  const { turns, status } = useConversationSnapshot(controller);
  const turn = turns[turnIndex ?? turns.length - 1] as TurnLike | undefined;
  if (!turn) return null;

  const l = { ...DEFAULT_LABELS, ...labels };
  const blocks = turn.blocks ?? [];

  return (
    <article
      className={`fd-turn ${className}`.trim()}
      data-testid="fd-assistant-turn"
      data-streaming={turn.streaming ? "true" : "false"}
      data-status={status}
    >
      {assistantName ? <div className="fd-turn-name">{assistantName}</div> : null}
      <div className="fd-turn-blocks">
        {blocks.map((b, i) => {
          if (b.kind === "text") {
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional and stateless
              <MessageBubble key={i} role="assistant">
                {b.text ?? ""}
              </MessageBubble>
            );
          }
          if (b.kind === "error") {
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional and stateless
              <MessageBubble key={i} role="quiet">
                {b.message ?? ""}
              </MessageBubble>
            );
          }
          // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional and stateless
          return <Fragment key={i}>{renderBlock?.(b, i)}</Fragment>;
        })}
        {turn.streaming && blocks.length === 0 ? (
          <span className="fd-turn-note" data-testid="fd-turn-thinking">
            {l.thinking}
          </span>
        ) : null}
        {turn.streaming && turn.connectionLost ? (
          <span
            className="fd-turn-note"
            data-testid="fd-turn-connection"
            data-connection={status === "disconnected" ? "lost" : "lag"}
          >
            {status === "disconnected" ? l.connectionLost : l.resumedLag}
          </span>
        ) : null}
        {turn.interrupted ? (
          <span className="fd-turn-note" data-testid="fd-turn-interrupted" data-kind="interrupted">
            {l.interrupted}
          </span>
        ) : null}
      </div>
    </article>
  );
}
