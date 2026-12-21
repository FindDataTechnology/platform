/**
 * @deprecated Frozen old primitive (component-library-base-ui 5.2).
 * New code must use `@finddatatechnology/facet-components`; this file’s
 * destination is listed in docs/component-library-migration.md. Existing
 * imports only shrink — design-lint’s `frozen-old-primitive` rule refuses a new
 * `@/components/ui/*` import and names the offending file.
 */
import * as React from "react"
import { cn } from "@/lib/utils"

// PageShell — the fixed heading hierarchy for work surfaces (web-design-system;
// unify-surface-shell). It exists because the visual review found the page title
// routinely losing to filter bars and stat rows ("heading hierarchy collapse").
// The contract is structural: title is always the first reading point; actions
// are right-anchored beside it; filters sit BELOW the header, never above it;
// the body scrolls inside the shell so the header stays put. Copy arrives as props.
//
// Two variants share the SAME heading scale (unify-surface-shell D2: the scale is
// not a page's free variable):
//   default    — list / form surfaces: header + optional filters + scrolling body.
//   full-bleed — canvas surfaces (chat, room, studio, fleets): a one-row narrow
//                header (optional back · title · status · actions) over a
//                flex-1 / min-h-0 content slot that does NOT build its own scroll,
//                so the canvas keeps owning its internal panes/scroll.
//
// The top-left gutter is not a constant: below md a drawer toggle sits there, and
// at md+ a HIDDEN nav rail puts its recall button in the same spot
// (shell-space-ownership). App marks the logo row with `data-nav`, so the header
// reserves the gutter only while something actually occupies it — a page title
// losing its first glyph to an invisible button was a real regression before.

export interface PageShellProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  title: React.ReactNode
  /** Test id for the heading itself, for surfaces whose title is asserted by
   *  e2e (the heading's text is the assertion; the id keeps the anchor). */
  titleTestId?: string
  subtitle?: React.ReactNode
  actions?: React.ReactNode
  filters?: React.ReactNode
  /** full-bleed only: a leading control (e.g. a back button) before the title. */
  back?: React.ReactNode
  /** full-bleed only: a status indicator rendered beside the title. */
  status?: React.ReactNode
  /** default = list/form shell; full-bleed = canvas shell (no built-in scroll). */
  variant?: "default" | "full-bleed"
  children: React.ReactNode
  className?: string
  bodyClassName?: string
}

const HEADING =
  "text-xl font-semibold leading-8 tracking-tight text-foreground"

// The drawer toggle (below md) and the hidden-rail recall (md+) both sit at
// left 8px, 40px wide. Reserve the gutter while either could be visible: below
// md always, at md+ only when the shell reports the rail hidden (`data-nav` on
// the App root, which is an ancestor of every page).
const HEADER_GUTTER = "pl-12 md:pl-6 md:group-data-[nav=hidden]:pl-12"

export function PageShell({
  title,
  titleTestId,
  subtitle,
  actions,
  filters,
  back,
  status,
  variant = "default",
  children,
  className,
  bodyClassName,
  ...props
}: PageShellProps) {
  if (variant === "full-bleed") {
    return (
      <div className={cn("flex h-full flex-col overflow-hidden", className)} {...props}>
        {/* Below md a floating drawer toggle sits at the top-left (App shell); at
            md+ a hidden rail puts its recall control in the same spot. Either way
            the header reserves that gutter — same rule as the default variant. */}
        <header className={cn("flex shrink-0 items-center gap-2 border-b border-border/60 pb-2 pr-4 pt-3 md:pr-6", HEADER_GUTTER)}>
          {back != null && <div className="shrink-0">{back}</div>}
          <div className="flex min-w-0 flex-1 flex-col justify-center">
            <h1 className={cn(HEADING, "truncate leading-tight")} data-testid={titleTestId}>
              {title}
            </h1>
            {subtitle != null && (
              <div className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</div>
            )}
          </div>
          {status != null && <span className="shrink-0">{status}</span>}
          {actions != null && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
        <div className={cn("flex min-h-0 flex-1 flex-col", bodyClassName)}>{children}</div>
      </div>
    )
  }

  return (
    <div className={cn("flex h-full flex-col overflow-hidden", className)} {...props}>
      {/* Below md a floating drawer toggle sits at the top-left (App shell), so
          the header reserves that gutter — otherwise the button covers the first
          glyph of every page title (measured 2026-11-09 at 640px: 「素材市场」
          lost its 材). Desktop keeps the normal padding. */}
      <header className="flex shrink-0 items-start justify-between gap-4 px-4 pb-3 pl-12 pt-4 md:px-6 md:pl-6">
        <div className="min-w-0">
          <h1 className={HEADING} data-testid={titleTestId}>
            {title}
          </h1>
          {subtitle != null && <p className="mt-1 text-sm leading-5 text-muted-foreground">{subtitle}</p>}
        </div>
        {actions != null && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
      {filters != null && <div className="shrink-0 px-4 pb-3 md:px-6">{filters}</div>}
      <div className={cn("min-h-0 flex-1 overflow-y-auto px-4 pb-4 md:px-6", bodyClassName)}>{children}</div>
    </div>
  )
}
