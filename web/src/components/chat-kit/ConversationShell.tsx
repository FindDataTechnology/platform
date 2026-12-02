// ConversationShell — the three mount shapes a conversation can take
// (openspec: unify-conversation-surface 3.2).
//
//   page   full page: an optional side rail beside the conversation
//   dock   in-surface copilot: a context bar above the conversation
//   embed  visitor / off-site: an identity bar and a quota bar above it
//
// The shells differ ONLY in that chrome. Everything below the bars — header,
// transcript, welcome, composer, activity — is the host's `children` and is
// identical in every variant. A shell must not grow its own bubble, streaming
// indicator or composer; those live in the kit (spec: 三种挂载壳只差外壳).
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type ConversationShellVariant = "page" | "dock" | "embed";

export interface ConversationShellProps {
  variant: ConversationShellVariant;
  /** `page` only: the rail that sits beside the conversation. */
  sidebar?: ReactNode;
  /** `dock` only: what the host surface is showing the assistant. */
  contextBar?: ReactNode;
  /** `embed` only: who the visitor is. */
  identityBar?: ReactNode;
  /** `embed` only: what they have left (quota / balance). */
  quotaBar?: ReactNode;
  /** Full-width strips above the body in every variant (offline banner, nav). */
  strips?: ReactNode;
  /** Beside the conversation inside the body column (plan panel, outline). */
  aside?: ReactNode;
  children: ReactNode;
  testId?: string;
}

export function ConversationShell({
  variant,
  sidebar,
  contextBar,
  identityBar,
  quotaBar,
  strips,
  aside,
  children,
  testId,
}: ConversationShellProps) {
  return (
    <div
      data-testid={testId ?? `conversation-shell-${variant}`}
      data-shell={variant}
      className="flex min-h-0 min-w-0 flex-1"
    >
      {variant === "page" ? sidebar : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {strips}
        {variant === "dock" ? contextBar : null}
        {variant === "embed" ? (
          <>
            {identityBar}
            {quotaBar}
          </>
        ) : null}
        {/* One body for all three shapes: the DOM a turn renders into does not
            depend on the shell around it. */}
        <div data-testid="conversation-body" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {children}
        </div>
      </div>
      {aside}
    </div>
  );
}
