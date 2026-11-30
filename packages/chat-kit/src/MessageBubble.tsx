import type { ReactNode } from "react";

export type BubbleRole = "user" | "assistant" | "quiet";

/** The one bubble. Structure and spacing live here; the host sets the colors
 *  through --fd-chat-* variables. */
export function MessageBubble({
  role,
  children,
  className = "",
}: {
  role: BubbleRole;
  children: ReactNode;
  className?: string;
}) {
  return <div className={`fd-bubble fd-bubble-${role} ${className}`.trim()}>{children}</div>;
}
