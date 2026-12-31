// ── Workbench host data client（us-dashboard-read-honest）─────────────────────
//
// One client for both hosts: for every wired widget (non-static, ability+op,
// ability present in the catalog) fetch
//   GET <base>/api/ability-ops/<ability>/<op>
// and interpret the read envelope `{ ok, data, sources[], sampledAt, reason? }`:
//   ok:false / HTTP error / network error → `states[id].error` (KPI never becomes 0)
//   ok:true + reason + empty data         → `states[id].empty` (honest empty)
//   ok:true                               → `data[id]` + provenance (sources / sampledAt)
// The client never invents values or defaults to 0.

export interface WorkbenchProvenance {
  sources: Array<{ id?: string; label?: string; url?: string } | string>;
  sampledAt?: string;
  reason?: string;
}

export interface WorkbenchWidgetStateLike {
  loading?: boolean;
  error?: string | { reason?: string; message?: string; code?: string } | null;
  empty?: string | { reason?: string } | null;
}

export interface LoadWorkbenchDataOptions {
  abilities?: readonly string[];
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LoadWorkbenchDataResult {
  data: Record<string, unknown>;
  states: Record<string, WorkbenchWidgetStateLike>;
  provenance: Record<string, WorkbenchProvenance>;
}

interface WidgetLike {
  id?: string;
  static?: boolean;
  ability?: string;
  op?: string;
  args?: unknown;
  [key: string]: unknown;
}

function flattenWidgets(spec: { groups?: Array<{ widgets?: unknown }>; widgets?: unknown } | null | undefined): WidgetLike[] {
  const out: WidgetLike[] = [];
  const push = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const w of list) if (w && typeof w === "object" && typeof (w as WidgetLike).id === "string") out.push(w as WidgetLike);
  };
  if (Array.isArray(spec?.groups)) for (const g of spec.groups) push(g?.widgets);
  push(spec?.widgets);
  return out;
}

export function wiredWidgetsForData(
  spec: { groups?: Array<{ widgets?: unknown }>; widgets?: unknown } | null | undefined,
  abilities?: readonly string[],
): WidgetLike[] {
  const known = abilities && abilities.length ? new Set(abilities) : null;
  return flattenWidgets(spec).filter((w) => {
    if (w.static === true) return false;
    if (typeof w.ability !== "string" || !w.ability || typeof w.op !== "string" || !w.op) return false;
    if (known && !known.has(w.ability)) return false;
    return true;
  });
}

function isEmptyData(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length === 0;
  return false;
}

export async function loadWorkbenchData(
  spec: { groups?: Array<{ widgets?: unknown }>; widgets?: unknown } | null | undefined,
  options: LoadWorkbenchDataOptions = {},
): Promise<LoadWorkbenchDataResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = options.baseUrl ?? "";
  const timeoutMs = options.timeoutMs ?? 15000;
  const widgets = wiredWidgetsForData(spec, options.abilities);
  const data: Record<string, unknown> = {};
  const states: Record<string, WorkbenchWidgetStateLike> = {};
  const provenance: Record<string, WorkbenchProvenance> = {};

  await Promise.all(
    widgets.map(async (widget) => {
      const id = widget.id as string;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onAbort = () => controller.abort();
      options.signal?.addEventListener("abort", onAbort);
      const argsQuery =
        widget.args && typeof widget.args === "object" ? `?args=${encodeURIComponent(JSON.stringify(widget.args))}` : "";
      const url = `${base}/api/ability-ops/${encodeURIComponent(widget.ability as string)}/${encodeURIComponent(widget.op as string)}${argsQuery}`;
      try {
        const res = await fetchImpl(url, { signal: controller.signal, headers: { accept: "application/json" }, credentials: "same-origin" });
        let body: Record<string, unknown> | null = null;
        try {
          body = (await res.json()) as Record<string, unknown>;
        } catch {
          body = null;
        }
        if (!res.ok || !body || body.ok === false) {
          const reason =
            (body && typeof body.reason === "string" && body.reason) ||
            (body && typeof body.message === "string" && body.message) ||
            `HTTP ${res.status}`;
          const code = body && typeof body.code === "string" ? body.code : "OP_FETCH_FAILED";
          states[id] = { error: { reason, code } };
          return;
        }
        const sources = Array.isArray(body.sources) ? (body.sources as WorkbenchProvenance["sources"]) : [];
        const sampledAt = typeof body.sampledAt === "string" ? body.sampledAt : undefined;
        const reason = typeof body.reason === "string" ? body.reason : undefined;
        provenance[id] = { sources, sampledAt, ...(reason ? { reason } : {}) };
        if (reason && isEmptyData(body.data)) {
          states[id] = { empty: { reason } };
          data[id] = Array.isArray(body.data) ? [] : body.data ?? null;
          return;
        }
        data[id] = body.data;
      } catch (error) {
        const aborted = (error as { name?: string })?.name === "AbortError";
        states[id] = {
          error: {
            reason: aborted ? `取数超时（>${Math.round(timeoutMs / 1000)}s）` : error instanceof Error ? error.message : "取数失败",
            code: aborted ? "OP_TIMEOUT" : "OP_FETCH_FAILED",
          },
        };
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      }
    }),
  );

  return { data, states, provenance };
}
