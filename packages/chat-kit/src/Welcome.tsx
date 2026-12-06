import type { ReactNode } from "react";

export interface WelcomeSuggestion {
  label: string;
  text: string;
}

/** Empty-state: one greeting, one lead, the suggestion cards. Picking a card
 *  fills the composer (the host decides whether to send). */
export function Welcome({
  title,
  lead,
  suggestions = [],
  onPick,
  children,
  className = "",
}: {
  title: string;
  lead?: string;
  suggestions?: WelcomeSuggestion[];
  onPick?: (text: string) => void;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`fd-welcome ${className}`.trim()}>
      <div>
        <h1 style={{ fontSize: "1.25rem", fontWeight: 600, margin: 0 }}>{title}</h1>
        {lead ? <p style={{ margin: "0.25rem 0 0", opacity: 0.75 }}>{lead}</p> : null}
      </div>
      {suggestions.length > 0 && (
        <div className="fd-welcome-suggestions">
          {suggestions.map((s) => (
            <button key={s.label} type="button" className="fd-welcome-card" onClick={() => onPick?.(s.text)}>
              <span style={{ display: "block", fontWeight: 500, marginBottom: 2 }}>{s.label}</span>
              <span style={{ display: "block", fontSize: "0.8em", opacity: 0.75 }}>{s.text}</span>
            </button>
          ))}
        </div>
      )}
      {children}
    </div>
  );
}
