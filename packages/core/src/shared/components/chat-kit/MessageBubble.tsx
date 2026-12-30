// MessageBubble — the one bubble for "someone said this" across every
// conversation surface (openspec: unify-conversation-surface). User bubbles
// share ONE fill token; assistant bubbles share one quiet surface. Hosts pass
// extra classes for width/layout, never a different color.
//
// unify-outward-conversation-windows §1.2: 壹座 now renders through the
// published @finddatatechnology/chat-kit primitive (the element + role class
// come from the package). 壹座 keeps its token classes via the package's
// `className` hook, so this is a behavior-preserving parity step until the full
// CSS-variable theme adapter lands.

import type { ReactNode } from "react";
import { MessageBubble as KitMessageBubble } from "@finddatatechnology/facet-components/chat/primitives";
import { cn } from "../../lib/utils";

export function MessageBubble({
  role,
  children,
  className,
}: {
  role: "user" | "assistant";
  children: ReactNode;
  className?: string;
}) {
  return (
    <KitMessageBubble
      role={role}
      className={cn(
        "max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2 text-sm",
        role === "user" ? "bg-chat-user-bubble text-chat-user-bubble-foreground ring-1 ring-border/70" : "bg-muted text-foreground",
        className,
      )}
    >
      {children}
    </KitMessageBubble>
  );
}
