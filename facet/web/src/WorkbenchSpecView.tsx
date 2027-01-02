// WorkbenchSpecView.tsx — 千面（FACET）宿主里的 #/workbench/:specId（add-workbench-runtime 4.1）。
//
// 与壹座 WorkbenchRoute 同构：只取 spec + ability 目录，交给 <Workbench>；动作落
// POST /api/ability-calls 留痕。看板专属布局代码为零。

import { useEffect, useState } from "react";
import { Workbench, EmptyState, ErrorState, LoadingState, loadWorkbenchData } from "@finddatatechnology/facet-components";

type LoadState =
  | { status: "loading" }
  | { status: "error"; reason: string; code?: string }
  | { status: "empty"; reason: string }
  | {
      status: "ready";
      spec: Parameters<typeof Workbench>[0]["spec"];
      abilities: string[];
      data: Parameters<typeof Workbench>[0]["data"];
      states: Parameters<typeof Workbench>[0]["states"];
      provenance: Parameters<typeof Workbench>[0]["provenance"];
    };

function specIdFromHash(): string {
  const path = window.location.hash.split("?")[0];
  const rest = path.startsWith("#/workbench/") ? path.slice("#/workbench/".length) : "";
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

export function WorkbenchSpecView() {
  const [specId, setSpecId] = useState(specIdFromHash);
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    const onHash = () => setSpecId(specIdFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    (async () => {
      try {
        const [specRes, catalogRes] = await Promise.all([fetch(`/api/workbench-specs/${encodeURIComponent(specId)}`), fetch("/api/ability-catalog")]);
        if (specRes.status === 404) {
          if (!cancelled) setState({ status: "empty", reason: `没有 id 为 ${specId} 的 workbench spec` });
          return;
        }
        if (!specRes.ok) {
          if (!cancelled) setState({ status: "error", reason: `workbench spec 读取失败（HTTP ${specRes.status}）`, code: "SPEC_FETCH_FAILED" });
          return;
        }
        const payload = (await specRes.json()) as { spec: Parameters<typeof Workbench>[0]["spec"] };
        let abilities: string[] = [];
        if (catalogRes.ok) {
          const catalog = (await catalogRes.json()) as { abilities?: Array<{ id?: string }> };
          abilities = (catalog.abilities ?? []).map((item) => String(item.id ?? "")).filter(Boolean);
        }
        // us-dashboard-read-honest：有线 widget 一律经 /api/ability-ops/<ability>/<op> 取数，
        // 统一 read envelope（data/sources/sampledAt/reason）；失败进 error 态、不渲染成 0。
        const loaded = await loadWorkbenchData(payload.spec, { abilities, timeoutMs: 30000 });
        if (!cancelled) {
          setState({
            status: "ready",
            spec: payload.spec,
            abilities,
            data: loaded.data,
            states: loaded.states as Parameters<typeof Workbench>[0]["states"],
            provenance: loaded.provenance as Parameters<typeof Workbench>[0]["provenance"],
          });
        }
      } catch (error) {
        if (!cancelled) setState({ status: "error", reason: error instanceof Error ? error.message : "workbench spec 读取失败", code: "SPEC_FETCH_FAILED" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [specId]);

  return (
    <div data-host="facet" data-workbench-route={specId} style={{ padding: 24 }}>
      {state.status === "loading" ? <LoadingState type="card" rows={4} label="加载 workbench spec…" /> : null}
      {state.status === "empty" ? <EmptyState title="没有这份 workbench spec" description={state.reason} /> : null}
      {state.status === "error" ? <ErrorState message={state.reason} code={state.code} /> : null}
      {state.status === "ready" ? (
        <Workbench
          spec={state.spec}
          abilities={state.abilities}
          data={state.data}
          states={state.states}
          provenance={state.provenance}
          onAction={(action) => {
            void fetch("/api/ability-calls", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                traceId: `wb-${specId}-${action.id}-${Date.now()}`,
                abilityId: action.ability,
                op: action.op,
                dashboardId: `workbench:${specId}`,
                widgetId: action.widgetId ?? action.id,
                kind: "action",
                status: "ok",
              }),
            }).catch(() => undefined);
          }}
        />
      ) : null}
    </div>
  );
}

export default WorkbenchSpecView;
