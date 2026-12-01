/** Runtime status line: color never alone — the label always renders. */
export function StatusLine({
  state,
  label,
  className = "",
}: {
  state: "idle" | "running" | "failed" | "waiting";
  label: string;
  className?: string;
}) {
  return (
    <span className={`fd-status ${className}`.trim()} data-state={state}>
      <span className="fd-status-dot" aria-hidden="true" />
      {label}
    </span>
  );
}
