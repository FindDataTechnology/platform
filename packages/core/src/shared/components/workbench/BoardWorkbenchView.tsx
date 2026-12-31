// BoardWorkbenchView.tsx — `#/dashboards/<key>`：把 /api/dashboards 里的 board 现场渲染成 <Workbench>。
//
// 看板总览卡片过去只能"打开看板"跳到手写页；现在只要是 workbench-spec/1 的 board
// （renderMode === "workbench"），这里就用同一份 spec 渲染：数据 widget 走
// /api/ability-ops/<ability>/<op> 读面（失败进 error 态、不画 0、空表说原因）。
// 原手写页不再内嵌（openspec 2.5），它退成右上角「打开完整页面」外链——页面级
// 交互留在页面，看板只负责数据，两边都不假装对方存在。
//
// 非 workbench 的 board（旧 pack 或纯 href）不假装能渲染：给出空态 + 原链接。

import { useEffect, useState } from "react";
import { EmptyState, ErrorState, LoadingState, Workbench, loadWorkbenchData } from "@finddatatechnology/facet-components";

type BoardEntry = {
  key: string;
  id: string;
  title: string;
  description?: string | null;
  source?: string;
  href?: string;
  renderMode?: string;
  specDigest?: string | null;
  spec?: Parameters<typeof Workbench>[0]["spec"] | null;
  specErrors?: string[];
};

type LoadState =
  | { status: "loading" }
  | { status: "error"; reason: string; code?: string }
  | { status: "empty"; reason: string; href?: string }
  | {
      status: "ready";
      board: BoardEntry;
      spec: Parameters<typeof Workbench>[0]["spec"];
      abilities: string[];
      data: Parameters<typeof Workbench>[0]["data"];
      states: Parameters<typeof Workbench>[0]["states"];
      provenance: Parameters<typeof Workbench>[0]["provenance"];
    };

function boardKeyFromHash(): string {
  const [path = ""] = window.location.hash.split("?");
  const rest = path.startsWith("#/dashboards/") ? path.slice("#/dashboards/".length) : "";
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

export interface BoardWorkbenchViewProps {
  /** Explicit board key (path-routed hosts like Base pass useParams().key). */
  boardKey?: string;
  /** Back link to the board hub. */
  backHref?: string;
  /** Translate board hrefs into the host's URL shape (FACET hash vs Base path). */
  hrefFor?: (href: string) => string;
  dataHost?: string;
}

export function BoardWorkbenchView({
  boardKey,
  backHref = "#/dashboards",
  hrefFor = (href) => href,
  dataHost = "facet",
}: BoardWorkbenchViewProps = {}) {
  const [key, setKey] = useState(() => boardKey ?? boardKeyFromHash());
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    if (boardKey !== undefined) {
      setKey(boardKey);
      return;
    }
    const onHash = () => setKey(boardKeyFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [boardKey]);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    (async () => {
      try {
        const [dashRes, catalogRes] = await Promise.all([
          fetch("/api/dashboards", { credentials: "same-origin", cache: "no-store" }),
          fetch("/api/ability-catalog"),
        ]);
        if (dashRes.status === 401) {
          if (!cancelled) setState({ status: "empty", reason: "看板需要登录后读取" });
          return;
        }
        if (!dashRes.ok) {
          if (!cancelled) setState({ status: "error", reason: `看板目录读取失败（HTTP ${dashRes.status}）`, code: "DASHBOARDS_FETCH_FAILED" });
          return;
        }
        const payload = (await dashRes.json()) as { dashboards?: BoardEntry[] };
        const board = (payload.dashboards ?? []).find((item) => item.key === key);
        if (!board) {
          if (!cancelled) setState({ status: "empty", reason: `看板目录里没有 key 为 ${key} 的条目（可能已随功能集卸载）` });
          return;
        }
        if (board.renderMode !== "workbench" || !board.spec) {
          if (!cancelled) {
            setState({
              status: "empty",
              reason:
                board.renderMode === "href"
                  ? `这块看板还没有 spec（${(board.specErrors ?? []).join("；") || "手写页"}），只能打开原页面`
                  : `这块看板以 ${board.renderMode ?? "未知"} 形态声明，不由 workbench 渲染`,
              href: board.href,
            });
          }
          return;
        }
        let abilities: string[] = [];
        if (catalogRes.ok) {
          const catalog = (await catalogRes.json()) as { abilities?: Array<{ id?: string }> };
          abilities = (catalog.abilities ?? []).map((item) => String(item.id ?? "")).filter(Boolean);
        }
        const loaded = await loadWorkbenchData(board.spec, { abilities, timeoutMs: 30000 });
        if (!cancelled) {
          setState({
            status: "ready",
            board,
            spec: board.spec,
            abilities,
            data: loaded.data,
            states: loaded.states as Parameters<typeof Workbench>[0]["states"],
            provenance: loaded.provenance as Parameters<typeof Workbench>[0]["provenance"],
          });
        }
      } catch (error) {
        if (!cancelled) setState({ status: "error", reason: error instanceof Error ? error.message : "看板读取失败", code: "DASHBOARDS_FETCH_FAILED" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key]);

  return (
    <div data-host={dataHost} data-dashboard-board={key} style={{ padding: 24 }}>
      <div style={{ marginBottom: 12, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <a href={backHref} data-testid="facet-board-back" style={{ fontSize: 13 }}>
          ← 看板总览
        </a>
        {state.status === "ready" ? (
          <span style={{ fontFamily: "var(--fc-font-mono, monospace)", fontSize: 12, opacity: 0.7 }} data-testid="facet-board-digest">
            {state.board.renderMode} · {state.board.specDigest ?? "—"}
          </span>
        ) : null}
        {state.status === "ready" && state.board.href ? (
          <a
            href={hrefFor(state.board.href)}
            data-testid="facet-board-open-page"
            style={{ fontSize: 13, marginLeft: "auto" }}
            title="原手写页仍保留（页面级交互在那边），看板不内嵌它"
          >
            打开完整页面 ↗
          </a>
        ) : null}
      </div>
      {state.status === "loading" ? <LoadingState type="card" rows={4} label="加载看板 spec…" /> : null}
      {state.status === "empty" ? (
        <EmptyState
          title="这块看板不能现场渲染"
          description={state.reason}
          action={
            state.href
              ? { label: "打开原页面", onClick: () => { window.location.href = hrefFor(state.href as string); }, testId: "facet-board-open-page" }
              : undefined
          }
        />
      ) : null}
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
                traceId: `board-${key}-${action.id}-${Date.now()}`,
                abilityId: action.ability,
                op: action.op,
                dashboardId: key,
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

export default BoardWorkbenchView;
