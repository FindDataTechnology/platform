// Shared ?focus=<kind>:<id> helpers (redesign-tide-workbench D5).
//
// Every object-bearing page parses the SAME `?focus=` form through parseFocus
// and renders the SAME missing-object note. Keeping it here means the five
// target pages do not grow five slightly different interpretations.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { objectUrl, parseFocus } from "@/lib/object-links";

export function useObjectFocus(kind: string): { id: string | null; raw: string | null } {
  const [searchParams] = useSearchParams();
  const parsed = parseFocus(searchParams.get("focus"));
  if (!parsed || !parsed.addressable || parsed.kind !== kind) return { id: null, raw: null };
  return { id: parsed.id, raw: searchParams.get("focus") };
}

export function ObjectFocusBanner({ show, testId = "object-focus-missing" }: { show: boolean; testId?: string }) {
  const { t } = useTranslation();
  if (!show) return null;
  return (
    <p
      role="status"
      data-testid={testId}
      className="mb-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
    >
      {t("common.objectFocusMissing")}
    </p>
  );
}


interface ObjectPayload {
  kind: string;
  id: string;
  summary?: Record<string, unknown>;
  edges?: { kind: string; id: string; label?: string | null; status?: string }[];
  status?: string;
}

/**
 * Read-only shared object inspector (redesign-tide-workbench D5/P3.4).
 * It consumes the SAME GET /api/objects/:kind/:id read face as fleet deep links:
 * summary fields come from the shared registry projection, edges are listed
 * without inventing a second type table, and a missing/unavailable object is
 * shown as an explicit state — never a fabricated blank.
 */
export function ObjectFocusInspector({
  kind,
  id,
  skip = false,
}: {
  kind: string;
  id: string | null;
  skip?: boolean;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<{ status: "idle" | "loading" | "ready" | "missing"; data?: ObjectPayload }>({
    status: "idle",
  });

  useEffect(() => {
    if (!id || skip) {
      setState({ status: "idle" });
      return;
    }
    let alive = true;
    setState({ status: "loading" });
    fetch(`/api/objects/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`, { credentials: "same-origin" })
      .then(async (r) => {
        if (!alive) return;
        const body = (await r.json().catch(() => ({}))) as ObjectPayload;
        if (!r.ok || body.status === "unavailable") {
          setState({ status: "missing" });
          return;
        }
        setState({ status: "ready", data: body });
      })
      .catch(() => {
        if (alive) setState({ status: "missing" });
      });
    return () => {
      alive = false;
    };
  }, [kind, id, skip]);

  if (!id || skip || state.status === "idle" || state.status === "loading") return null;
  if (state.status === "missing") {
    return (
      <p
        role="status"
        data-testid="object-focus-unavailable"
        className="mb-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
      >
        {t("common.objectFocusMissing")}
      </p>
    );
  }
  const summary = state.data?.summary ?? {};
  const entries = Object.entries(summary).filter(([, v]) => v !== null && v !== undefined && v !== "");
  const edges = (state.data?.edges ?? []).filter((e) => e && e.id);
  return (
    <section
      data-testid="object-inspector"
      data-object-kind={kind}
      data-object-id={id}
      aria-label={`${kind}:${id}`}
      className="mb-3 rounded-md border border-border bg-card p-3 text-xs"
    >
      <div className="mb-1 font-mono text-[11px] text-muted-foreground">{kind}:{id}</div>
      {entries.length > 0 ? (
        <dl className="flex flex-wrap gap-x-4 gap-y-1">
          {entries.map(([field, value]) => (
            <div key={field} className="flex min-w-0 gap-1" data-field={field}>
              <dt className="text-muted-foreground">{field}</dt>
              <dd className="min-w-0 truncate">{String(value)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {edges.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-1.5" data-testid="object-inspector-edges">
          {edges.map((edge) => {
            const href = objectUrl(edge.kind, edge.id);
            return (
              <li key={`${edge.kind}:${edge.id}`}>
                {href ? (
                  <Link to={href} className="text-primary hover:underline">
                    {edge.label || `${edge.kind}:${edge.id}`}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">{edge.label || `${edge.kind}:${edge.id}`}</span>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
