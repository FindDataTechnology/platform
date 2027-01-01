// Chat ability dock shell (ADR-0038): presentation-only wrapper used by
// CopilotDock and other embedded hosts. Keeps existing test ids/classes when
// the host passes them; owns no fetch/router/auth state.
import type { CSSProperties, PointerEvent, ReactNode } from "react";

export interface ChatDockProps {
  open?: boolean;
  title?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  placement?: "left" | "right" | "float" | string;
  maximized?: boolean;
  testId?: string;
  ariaHidden?: boolean;
  className?: string;
  style?: CSSProperties;
  headerClassName?: string;
  bodyClassName?: string;
  onPointerUp?: (event: PointerEvent<HTMLElement>) => void;
}

export function ChatDock({
  open = true,
  title,
  actions,
  children,
  placement = "right",
  maximized = false,
  testId = "chat-dock",
  ariaHidden,
  className = "",
  style,
  headerClassName = "flex items-center justify-between border-b border-border bg-card px-3 py-2",
  bodyClassName = "min-h-0 flex-1 flex flex-col",
  onPointerUp,
}: ChatDockProps) {
  return (
    <aside
      data-testid={testId}
      aria-hidden={ariaHidden ?? !open}
      data-maximized={maximized ? "on" : "off"}
      data-placement={placement}
      className={className}
      style={style}
      onPointerUp={onPointerUp}
    >
      <div className={headerClassName}>
        <span className="min-w-0 truncate text-sm font-medium">{title}</span>
        {actions ? <div className="flex items-center gap-1">{actions}</div> : null}
      </div>
      <div data-testid={`${testId}-body`} className={bodyClassName}>
        {children}
      </div>
    </aside>
  );
}
