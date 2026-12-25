// Welcome — the shared empty-state structure (openspec: unify-conversation-surface 2.4).
//
// A host injects the slots: greeting, suggestions, recents, secondary surfaces
// and primary action. 壹座 passes its full inventory; a weakened host (e.g. an
// embed or a line copilot) can pass a greeting and a couple of suggestions and
// nothing else. The structure and the suggestion behavior are the kit's, not
// the host's: a suggestion PREFILLS the composer and never sends — the dedupe
// of `onPrefill` here means a host cannot wire a click straight to `send`.
//
// `secondary` renders AFTER suggestions/recents and before the footer. First-
// run questionnaires/guidance belong there: a logged-in user must see the
// conversation surface (prompts + recents) first, not a tall questionnaire
// pushing the product below the fold (2026-12-25 chat-first ordering).

import { useState, type ComponentType, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface WelcomeSuggestion {
  key: string;
  title: string;
  // The full text handed to `onPrefill`; the row shows the first line only.
  text: string;
  icon?: ComponentType<{ className?: string }>;
}

export interface WelcomeRecent {
  id: string;
  title: string;
  updatedAt?: string | number;
}

export interface WelcomeProps {
  greeting: ReactNode;
  // Slots. `children` renders between the greeting and the suggestions — the
  // place for a compact selector/guide that the prompts depend on.
  children?: ReactNode;
  suggestions?: ReactNode;
  recents?: ReactNode;
  // Renders after recents, before the footer: onboarding/guidance surfaces that
  // must not displace the prompt list or recent chats.
  secondary?: ReactNode;
  primaryAction?: ReactNode;
  testId?: string;
}

export function Welcome({ greeting, children, suggestions, recents, secondary, primaryAction, testId }: WelcomeProps) {
  return (
    <div
      data-testid={testId}
      className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 py-10"
    >
      {/* my-auto, not justify-center: an overflowing flex-centered child splits
          the overflow above AND below, and scrollTop cannot go negative — the
          top of the content becomes permanently unreachable (the copilot
          dock's short iframe hid the greeting's first row). Margin auto
          centers only while the content fits and collapses to top-aligned
          (fully scrollable) when it does not. */}
      <div className="mx-auto my-auto flex w-full max-w-4xl flex-col gap-8">
        <h1 className="text-[1.75rem] font-semibold tracking-tight text-foreground">{greeting}</h1>
        {children}
        {suggestions}
        {recents}
        {secondary}
        {primaryAction}
      </div>
    </div>
  );
}

export interface WelcomeSuggestionsProps {
  items: WelcomeSuggestion[];
  onPrefill: (text: string) => void;
  heading?: ReactNode;
  headingId?: string;
}

export function WelcomeSuggestions({
  items,
  onPrefill,
  heading,
  headingId = "welcome-prompts-heading",
}: WelcomeSuggestionsProps) {
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      {heading ? (
        <h2 id={headingId} className="text-sm font-medium text-muted-foreground">
          {heading}
        </h2>
      ) : null}
      {/* Was a 2x2 grid of identical bordered cards — the "card scaffold"
          the craft floor flags. A single command-list reads denser, ranks
          the titles cleanly, and turns the whole block into one surface. */}
      <ul className="flex flex-col overflow-hidden rounded-xl border border-border bg-card/60">
        {items.map(({ key, icon: Icon, title, text }) => {
          return (
            <li key={key}>
              <Button variant="bare"
                type="button"
                data-testid="welcome-prompt-card"
                data-prompt-key={key}
                onClick={() => onPrefill(text)}
                className="group flex w-full items-center gap-3 border-b border-border/60 px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
              >
                {Icon ? (
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary">
                    <Icon className="h-4 w-4" />
                  </span>
                ) : null}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-sm font-medium text-foreground">{title}</span>
                  {/* Preview collapses the multi-line starter template to its
                      first line — the prefill keeps the full text. */}
                  <span className="truncate text-xs text-muted-foreground">
                    {text.replace(/\s*\n+\s*/g, " ")}
                  </span>
                </span>
                <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground/0 transition-colors group-hover:text-muted-foreground" />
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export interface WelcomeRecentsProps {
  items: WelcomeRecent[];
  onOpen: (id: string) => void;
  heading?: ReactNode;
  headingId?: string;
  preview?: number;
  viewAllLabel?: string;
  viewLessLabel?: string;
  /** Locale-aware timestamp formatter; defaults to the browser locale. */
  formatDate?: (value: string | number | undefined) => string | undefined;
}

export function WelcomeRecents({
  items,
  onOpen,
  heading,
  headingId = "welcome-recent-heading",
  preview = 5,
  viewAllLabel,
  viewLessLabel,
  formatDate,
}: WelcomeRecentsProps) {
  const [showAll, setShowAll] = useState(false);
  const recent = showAll ? items : items.slice(0, preview);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        {heading ? (
          <h2 id={headingId} className="text-sm font-medium text-muted-foreground">
            {heading}
          </h2>
        ) : null}
        {items.length > preview && viewAllLabel && viewLessLabel && (
          <Button variant="bare"
            type="button"
            data-testid="welcome-view-all"
            onClick={() => setShowAll((v) => !v)}
            className="-my-1.5 inline-flex min-h-7 items-center text-xs text-muted-foreground hover:text-foreground"
          >
            {showAll ? viewLessLabel : viewAllLabel}
          </Button>
        )}
      </div>
      <ul className="flex flex-col gap-1">
        {recent.map((s) => (
          <li key={s.id}>
            <Button variant="bare"
              type="button"
              data-testid="welcome-recent-row"
              data-session-id={s.id}
              onClick={() => onOpen(s.id)}
              className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-muted"
            >
              <span className="truncate text-foreground">{s.title}</span>
              {s.updatedAt && (
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatDate ? formatDate(s.updatedAt) : new Date(s.updatedAt).toLocaleString()}
                </span>
              )}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
