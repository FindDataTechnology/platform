// One summary renderer for every entry point. The field subset and char caps
// come from the shared registry via projectSummary — no surface picks its own.
import { projectSummary } from "@/lib/object-links";

export function ObjectSummary({
  kind,
  raw,
  className,
}: {
  kind: string;
  raw: Record<string, unknown>;
  className?: string;
}) {
  const summary = projectSummary(kind, raw);
  return (
    <span className={className} data-testid={`object-summary-${kind}`}>
      {Object.entries(summary)
        .filter(([, value]) => value !== null && value !== undefined && value !== "")
        .map(([field, value], i) => (
          <span key={field} data-field={field}>
            {i > 0 ? " · " : ""}
            {String(value)}
          </span>
        ))}
    </span>
  );
}
