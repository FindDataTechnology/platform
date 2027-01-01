// Pack Workbench (#/dashboards) — the signed-in home for operating installed
// packs. This is the production implementation of the accepted "Pack
// workbench" interaction model:
//   · left rail: Workbench home, My packs (each with its views), Platform
//     workbenches, search, market links — collapsible to an icon rail
//   · pack workspace: pack header + Overview/Views tabs; pack dashboards are
//     embedded in place (same-origin /api/pack-dashboard/*), with refresh,
//     open-in-new-window, Ask FACET, and Focus canvas
//   · platform workspace: host/layer boards launch into their own page
//   · Focus canvas hides the sidebar, shell header, pack header and tabs so
//     the stage gets the whole viewport; Esc exits
//
// All data comes from the two read faces every host already exposes:
// GET /api/dashboards (registry projection) and GET /api/mypacks (installed
// packs + manifests). No pack is hard-coded here.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Activity,
  BookOpen,
  Brain,
  Cable,
  ChevronRight,
  Database,
  ExternalLink,
  FolderKanban,
  Home,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  ListChecks,
  Maximize2,
  MessageSquareText,
  Minimize2,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Store,
  X,
} from "lucide-react";
import { EmptyState, ErrorState, Skeleton } from "@platform/core/shared/components/ui/states-kit";
import { MYPACKS_VIEW_HASH } from "./my-packs-model";
import { readWorkbenchSelection, workbenchLink, type WorkbenchLinkMode } from "./workbench-links";
import {
  WORKBENCH_SIDEBAR_STORAGE_KEY,
  boardViewId,
  buildWorkbenchModel,
  filterWorkbench,
  packGlyph,
  resolveSelection,
  workbenchHash,
  type DashboardPayloadLike,
  type MyPacksPayloadLike,
  type PackWorkbenchView as PackWorkbenchViewKind,
  type WorkbenchBoard,
  type WorkbenchPackGroup,
  type WorkbenchSelection,
} from "./pack-workbench-model";

export interface PackWorkbenchViewProps {
  /** Tells the shell to hide its header while Focus canvas is active. */
  onImmersiveChange?: (immersive: boolean) => void;
  /** Opens the in-page FACET conversation scoped to the current pack view. */
  onAskFacet?: (context: string) => void;
  /** "hash" (FACET default) or "path" (Base routes: /dashboards, /packs, /tide). */
  linkMode?: WorkbenchLinkMode;
  /**
   * Which shell is hosting this view. "facet" (default) renders FACET's own
   * eyebrow; "base" renders the Base host boundary bar: installed packs come
   * from Base's install table, while the dashboard catalog/runtime is FACET's.
   */
  host?: "facet" | "base";
}

interface HealthPayloadLike {
  ok?: boolean;
  buildSha?: string;
  builtAt?: string;
}

interface RuntimeStatusLike {
  ok?: boolean;
  generatedAt?: string;
  active?: { sha?: string; short?: string; builtAt?: string } | null;
  pending?: { sha?: string; short?: string } | null;
  origin?: { behind?: number; upToDate?: boolean } | null;
  disk?: { ok?: boolean; freeGb?: number } | null;
  leases?: unknown[];
  staleLeases?: number;
}

function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

function readStoredBool(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeStoredBool(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? "1" : "0");
  } catch {
    /* storage unavailable: keep the in-memory state */
  }
}

function builtinTextKey(id: string, field: "Title" | "Desc"): string | null {
  if (id === "observability") return `facetFleets.board.hubObservability${field}`;
  if (id === "tide-human-board") return `facetFleets.board.hubTide${field}`;
  return null;
}

function layerTextKey(dashboardId: string | null | undefined, field: "Title" | "Desc"): string | null {
  switch (dashboardId) {
    case "knowledge-workbench":
      return `facetFleets.board.hubLayerKnowledge${field}`;
    case "memory-workbench":
      return `facetFleets.board.hubLayerMemory${field}`;
    case "rbac-console":
      return `facetFleets.board.hubLayerRbac${field}`;
    case "mcp-catalog":
      return `facetFleets.board.hubLayerMcp${field}`;
    case "skills-catalog":
      return `facetFleets.board.hubLayerSkills${field}`;
    case "my-packs":
      return `facetFleets.board.hubLayerPacks${field}`;
    default:
      return null;
  }
}

function layerProviderKey(dashboardId: string | null | undefined): string | null {
  if (dashboardId === "knowledge-workbench") return "facetFleets.board.hubLayerProviderKnowledge";
  if (dashboardId === "memory-workbench") return "facetFleets.board.hubLayerProviderMemory";
  return null;
}

/** A small, deterministic icon per family of host board. Pack boards use the
 *  generic dashboard glyph because their identity is the pack itself. */
function BoardIcon({ board, className = "h-4 w-4" }: { board: WorkbenchBoard; className?: string }) {
  const id = board.dashboardId ?? board.id;
  if (board.source === "builtin") {
    if (id === "observability") return <Activity className={className} aria-hidden />;
    if (id === "tide-human-board") return <Layers className={className} aria-hidden />;
    if (id === "artifacts") return <FolderKanban className={className} aria-hidden />;
    return <LayoutGrid className={className} aria-hidden />;
  }
  if (board.source === "layer") {
    switch (id) {
      case "knowledge-workbench":
        return <BookOpen className={className} aria-hidden />;
      case "memory-workbench":
        return <Brain className={className} aria-hidden />;
      case "rbac-console":
        return <ShieldCheck className={className} aria-hidden />;
      case "mcp-catalog":
        return <Cable className={className} aria-hidden />;
      case "skills-catalog":
        return <Sparkles className={className} aria-hidden />;
      case "my-packs":
        return <ListChecks className={className} aria-hidden />;
      default:
        return <Plug className={className} aria-hidden />;
    }
  }
  return <LayoutDashboard className={className} aria-hidden />;
}

function PackGlyph({ name, size = "md" }: { name: string; size?: "sm" | "md" | "lg" }) {
  const sizeClass =
    size === "sm" ? "h-6 w-6 text-xs" : size === "lg" ? "h-11 w-11 text-base" : "h-8 w-8 text-xs";
  return (
    <span
      aria-hidden
      className={cx(
        "flex shrink-0 items-center justify-center rounded-lg bg-muted font-semibold text-foreground ring-1 ring-border",
        sizeClass,
      )}
    >
      {packGlyph(name)}
    </span>
  );
}

const GHOST_BTN =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";
const PRIMARY_BTN =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const ICON_ONLY =
  "inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function isSameSelection(a: WorkbenchSelection | null, b: WorkbenchSelection): boolean {
  if (!a) return false;
  if (a.kind !== b.kind) return false;
  if (a.kind === "home" && b.kind === "home") return true;
  if (a.kind === "platform" && b.kind === "platform") return a.key === b.key;
  if (a.kind === "pack" && b.kind === "pack") {
    if (a.packId !== b.packId) return false;
    if (a.view === b.view) return true;
    if (a.view && b.view && typeof a.view === "object" && typeof b.view === "object") {
      return a.view.boardId === b.view.boardId;
    }
  }
  return false;
}

export function PackWorkbenchView({ onImmersiveChange, onAskFacet, linkMode = "hash", host = "facet" }: PackWorkbenchViewProps) {
  const { t } = useTranslation();

  const [dashPayload, setDashPayload] = useState<DashboardPayloadLike | null>(null);
  const [myPacksPayload, setMyPacksPayload] = useState<MyPacksPayloadLike | null>(null);
  const [healthPayload, setHealthPayload] = useState<HealthPayloadLike | null>(null);
  const [runtimePayload, setRuntimePayload] = useState<RuntimeStatusLike | null>(null);
  const [liveTick, setLiveTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [selection, setSelection] = useState<WorkbenchSelection | null>(() =>
    readWorkbenchSelection(linkMode, window.location.hash, window.location.pathname, window.location.search),
  );
  const [query, setQuery] = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readStoredBool(WORKBENCH_SIDEBAR_STORAGE_KEY));
  const [focusMode, setFocusMode] = useState(false);
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 1023px)").matches : false,
  );

  // Browser back/forward (and direct hash edits on the FACET shell) re-read
  // the deep link in whichever route mode the host mounted us in.
  useEffect(() => {
    const eventName = linkMode === "path" ? "popstate" : "hashchange";
    const onUrlChange = () =>
      setSelection(
        readWorkbenchSelection(linkMode, window.location.hash, window.location.pathname, window.location.search),
      );
    window.addEventListener(eventName, onUrlChange);
    return () => window.removeEventListener(eventName, onUrlChange);
  }, [linkMode]);

  // Read all host faces together. /api/mypacks failing is metadata-only: the
  // boards still render from /api/dashboards with a warning. /api/health and
  // /api/runtime/status are a separate live-polling channel below so embedded
  // dashboards get fresh runtime snapshots without reloading the whole workbench.
  useEffect(() => {
    void reloadTick;
    let alive = true;
    setLoading(true);
    setLoadError(null);
    (async () => {
      try {
        const [dashResult, myResult] = await Promise.allSettled([
          fetch("/api/dashboards", { credentials: "same-origin", cache: "no-store" }),
          fetch("/api/mypacks", { credentials: "same-origin", cache: "no-store" }),
        ]);
        if (!alive) return;
        if (dashResult.status === "rejected") {
          throw new Error(dashResult.reason instanceof Error ? dashResult.reason.message : "network");
        }
        const dashRes = dashResult.value;
        if (!dashRes.ok) {
          setLoadError(dashRes.status === 401 ? "authentication_required" : `HTTP ${dashRes.status}`);
          setLoading(false);
          return;
        }
        let dashJson: DashboardPayloadLike;
        try {
          dashJson = (await dashRes.json()) as DashboardPayloadLike;
        } catch {
          if (alive) {
            setLoadError("invalid_json");
            setLoading(false);
          }
          return;
        }
        let myJson: MyPacksPayloadLike | null = null;
        if (myResult.status === "fulfilled" && myResult.value.ok) {
          try {
            myJson = (await myResult.value.json()) as MyPacksPayloadLike;
          } catch {
            myJson = null;
          }
        }
        if (!alive) return;
        setDashPayload(dashJson);
        setMyPacksPayload(myJson);
        setLoading(false);
      } catch (err) {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : "network");
        setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  // Live runtime channel: /api/health identifies the running FACET build and
  // /api/runtime/status exposes the local release manager state. Polling every
  // 20s (paused while the tab is hidden) keeps the snapshot pushed into the
  // embedded dashboard fresh; explicit "refresh runtime" actions bump liveTick.
  useEffect(() => {
    void liveTick;
    let alive = true;
    const readJson = async <T,>(url: string): Promise<T | null> => {
      try {
        const res = await fetch(url, { credentials: "same-origin", cache: "no-store" });
        if (!res.ok) return null;
        return (await res.json()) as T;
      } catch {
        return null;
      }
    };
    const load = async () => {
      const [healthJson, runtimeJson] = await Promise.all([
        readJson<HealthPayloadLike>("/api/health"),
        readJson<RuntimeStatusLike>("/api/runtime/status"),
      ]);
      if (!alive) return;
      setHealthPayload(healthJson);
      setRuntimePayload(runtimeJson);
    };
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 20000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [liveTick]);

  // Track the narrow breakpoint: below 1024 the sidebar stays an icon rail so
  // the canvas never gets squeezed and the page never scrolls horizontally.
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1023px)");
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // Focus canvas is a shell-wide mode: App hides its header while it is on.
  useEffect(() => {
    onImmersiveChange?.(focusMode);
    return () => onImmersiveChange?.(false);
  }, [focusMode, onImmersiveChange]);

  useEffect(() => {
    if (!focusMode) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setFocusMode(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusMode]);

  const fatalReason = loadError ?? (dashPayload?.ok === false ? dashPayload.error?.reason ?? "unknown" : null);
  const model = useMemo(() => buildWorkbenchModel(dashPayload, myPacksPayload), [dashPayload, myPacksPayload]);
  const normalizedSelection = useMemo(() => resolveSelection(selection, model), [selection, model]);
  const normalizedHash = useMemo(() => workbenchHash(normalizedSelection), [normalizedSelection]);
  const filtered = useMemo(() => filterWorkbench(model, query), [model, query]);

  // Keep the URL deep link in sync with what the canvas actually shows. When
  // no explicit selection was given (or it pointed at an uninstalled pack),
  // the fallback is written back so a copied URL reproduces the same view.
  useEffect(() => {
    if (loading || fatalReason) return;
    if (selection !== normalizedSelection && !isSameSelection(selection, normalizedSelection)) {
      setSelection(normalizedSelection);
    }
    if (linkMode === "path") {
      const target = workbenchLink(normalizedHash, "path");
      const current = `${window.location.pathname}${window.location.search}`;
      if (current !== target) window.history.replaceState(null, "", target);
    } else if (window.location.hash !== normalizedHash) {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}${normalizedHash}`,
      );
    }
  }, [loading, fatalReason, selection, normalizedSelection, normalizedHash, linkMode]);

  const select = useCallback(
    (next: WorkbenchSelection) => {
      setSelection(next);
      const target = workbenchHash(next);
      if (linkMode === "path") {
        const url = workbenchLink(target, "path");
        const current = `${window.location.pathname}${window.location.search}`;
        if (current !== url) window.history.replaceState(null, "", url);
      } else if (window.location.hash !== target) {
        window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${target}`);
      }
    },
    [linkMode],
  );

  // 平台看板：声明了 workbench-spec/1 的由 #/dashboards/<key> 现场渲染
  // （真实 ability op 取数 + 原页面 iframe）；没有 spec 的仍走站内 iframe 视图。
  const openPlatform = useCallback(
    (board: WorkbenchBoard) => {
      if (board.renderMode === "workbench" || board.renderMode === "spec") {
        const target = `#/dashboards/${encodeURIComponent(board.key)}`;
        if (linkMode === "path") {
          window.location.assign(workbenchLink(target, "path"));
        } else if (window.location.hash !== target) {
          window.location.hash = target;
        }
        return;
      }
      select({ kind: "platform", key: board.key });
    },
    [select, linkMode],
  );

  const toggleSidebar = useCallback(() => {
    if (narrow) return;
    setSidebarCollapsed((prev) => {
      const next = !prev;
      writeStoredBool(WORKBENCH_SIDEBAR_STORAGE_KEY, next);
      return next;
    });
  }, [narrow]);

  const collapsed = sidebarCollapsed || narrow;

  const activePack: WorkbenchPackGroup | null =
    normalizedSelection.kind === "pack"
      ? model.packs.find((p) => p.packId === normalizedSelection.packId) ?? null
      : null;
  const activePlatform: WorkbenchBoard | null =
    normalizedSelection.kind === "platform"
      ? model.platform.find((b) => b.key === normalizedSelection.key) ?? null
      : null;
  const activeView: PackWorkbenchViewKind | null =
    normalizedSelection.kind === "pack" ? normalizedSelection.view : null;
  const activeBoardId = activeView && typeof activeView === "object" ? activeView.boardId : null;
  const activeBoard: WorkbenchBoard | null =
    activePack && activeBoardId
      ? activePack.boards.find((b) => boardViewId(b) === activeBoardId) ?? null
      : null;

  const boardTitle = useCallback(
    (board: WorkbenchBoard) => {
      if (board.source === "builtin") {
        const key = builtinTextKey(board.id, "Title");
        if (key) return t(key, { defaultValue: board.title });
      }
      if (board.source === "layer") {
        const key = layerTextKey(board.dashboardId, "Title");
        if (key) return t(key, { defaultValue: board.title });
      }
      return board.title;
    },
    [t],
  );

  const boardDesc = useCallback(
    (board: WorkbenchBoard) => {
      if (board.source === "builtin") {
        const key = builtinTextKey(board.id, "Desc");
        if (key) return t(key, { defaultValue: board.description ?? "" });
      }
      if (board.source === "layer") {
        const key = layerTextKey(board.dashboardId, "Desc");
        if (key) return t(key, { defaultValue: board.description ?? "" });
      }
      return board.description ?? "";
    },
    [t],
  );

  const boardProvider = useCallback(
    (board: WorkbenchBoard) => {
      if (board.source === "layer") {
        const key = layerProviderKey(board.dashboardId);
        const fallback = board.providerName ?? board.owner ?? "layer";
        if (key) return t(key, { defaultValue: fallback });
      }
      if (board.source === "builtin") return t("facetWorkbench.sourceBuiltin");
      return board.providerName ?? board.owner ?? "";
    },
    [t],
  );

  const askContext = useCallback(() => {
    if (activePack) {
      const viewName = activeBoard ? activeBoard.title : t("facetWorkbench.overviewTab");
      onAskFacet?.(t("facetWorkbench.askFacetContext", { pack: activePack.name, view: viewName }));
      return;
    }
    if (activePlatform) {
      onAskFacet?.(t("facetWorkbench.askFacetContext", { pack: boardProvider(activePlatform), view: boardTitle(activePlatform) }));
    }
  }, [activePack, activeBoard, activePlatform, boardProvider, boardTitle, onAskFacet, t]);

  const refreshRuntime = useCallback(() => {
    setLiveTick((n) => n + 1);
  }, []);

  const refreshCurrent = useCallback(() => {
    setRefreshNonce((n) => n + 1);
    setReloadTick((n) => n + 1);
    setLiveTick((n) => n + 1);
  }, []);

  const initialLoading = loading && !dashPayload && !fatalReason;

  // ── Sidebar ────────────────────────────────────────────────────────────────
  const sidebar = (
    <aside
      aria-label={t("facetWorkbench.sidebar")}
      data-testid="facet-workbench-sidebar"
      data-collapsed={collapsed ? "1" : "0"}
      className={cx(
        "flex min-h-0 shrink-0 flex-col border-r border-border bg-card",
        collapsed ? "w-14" : "w-60",
      )}
    >
      <div className={cx("flex h-12 shrink-0 items-center border-b border-border", collapsed ? "justify-center px-1" : "justify-between px-3")}>
        {collapsed ? (
          narrow ? (
            <LayoutGrid className="h-4 w-4 text-muted-foreground" aria-hidden />
          ) : (
            <button
              type="button"
              data-testid="facet-workbench-sidebar-toggle"
              aria-label={t("facetWorkbench.expandSidebar")}
              aria-expanded={false}
              title={t("facetWorkbench.expandSidebar")}
              onClick={toggleSidebar}
              className={ICON_ONLY}
            >
              <PanelLeftOpen className="h-4 w-4" aria-hidden />
            </button>
          )
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-2">
              <LayoutGrid className="h-4 w-4 shrink-0 text-primary" aria-hidden />
              <span className="truncate text-sm font-semibold">{t("facetWorkbench.title")}</span>
            </div>
            <button
              type="button"
              data-testid="facet-workbench-sidebar-toggle"
              aria-label={t("facetWorkbench.collapseSidebar")}
              aria-expanded={true}
              title={t("facetWorkbench.collapseSidebar")}
              onClick={toggleSidebar}
              className={ICON_ONLY}
            >
              <PanelLeftClose className="h-4 w-4" aria-hidden />
            </button>
          </>
        )}
      </div>

      {!collapsed && (
        <div className="shrink-0 px-3 pb-2 pt-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("facetWorkbench.searchPlaceholder")}
              aria-label={t("facetWorkbench.searchPlaceholder")}
              data-testid="facet-workbench-search"
              className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        </div>
      )}

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 pt-1">
        <button
          type="button"
          data-testid="facet-workbench-home"
          aria-current={normalizedSelection.kind === "home" ? "page" : undefined}
          title={t("facetWorkbench.homeHint")}
          onClick={() => select({ kind: "home" })}
          className={cx(
            "relative flex items-center rounded-md text-xs transition-colors",
            collapsed ? "mx-auto h-9 w-9 justify-center" : "h-8 w-full gap-2 px-2 text-left",
            normalizedSelection.kind === "home"
              ? "bg-accent font-medium text-foreground"
              : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
          )}
        >
          <Home className="h-4 w-4 shrink-0" aria-hidden />
          {!collapsed && <span className="truncate">{t("facetWorkbench.home")}</span>}
        </button>

        {collapsed && (
          <div className="my-2 border-t border-border" aria-hidden />
        )}

        {filtered.packs.length > 0 && (
          <div className={cx(collapsed ? "mt-1 space-y-1" : "mt-3")}>
            {!collapsed && (
              <div className="flex items-center justify-between px-2 pb-1 text-xs font-medium text-muted-foreground">
                <span>{t("facetWorkbench.myPacks")}</span>
                <span className="font-mono">{filtered.packs.length}</span>
              </div>
            )}
            <div className={collapsed ? "space-y-1" : "space-y-0.5"}>
              {filtered.packs.map((pack) => {
                const active = normalizedSelection.kind === "pack" && normalizedSelection.packId === pack.packId;
                return (
                  <button
                    key={pack.packId}
                    type="button"
                    data-testid={`facet-workbench-pack-${pack.packId}`}
                    aria-current={active ? "page" : undefined}
                    title={collapsed ? `${pack.name} · ${t("facetWorkbench.viewsCount", { count: pack.boards.length })}` : undefined}
                    onClick={() => select({ kind: "pack", packId: pack.packId, view: null })}
                    className={cx(
                      "relative flex items-center rounded-md text-xs transition-colors",
                      collapsed ? "mx-auto h-9 w-9 justify-center" : "h-8 w-full gap-2 px-2 text-left",
                      active
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                    )}
                  >
                    {active && (
                      <span className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-primary" aria-hidden />
                    )}
                    <PackGlyph name={pack.name} size="sm" />
                    {!collapsed && (
                      <>
                        <span className="min-w-0 flex-1 truncate">{pack.name}</span>
                        <span className="shrink-0 font-mono text-xs text-muted-foreground">{pack.boards.length}</span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {filtered.platform.length > 0 && (
          <div className={cx(collapsed ? "mt-2 space-y-1 border-t border-border pt-2" : "mt-4")}>
            {!collapsed && (
              <div className="flex items-center justify-between px-2 pb-1 text-xs font-medium text-muted-foreground">
                <span>{t("facetWorkbench.platform")}</span>
                <span className="font-mono">{filtered.platform.length}</span>
              </div>
            )}
            <div className={collapsed ? "space-y-1" : "space-y-0.5"}>
              {filtered.platform.map((board) => {
                const active = normalizedSelection.kind === "platform" && normalizedSelection.key === board.key;
                const title = boardTitle(board);
                return (
                  <button
                    key={board.key}
                    type="button"
                    data-testid={`facet-workbench-platform-${board.key}`}
                    aria-current={active ? "page" : undefined}
                    title={collapsed ? title : boardDesc(board) || title}
                    onClick={() => openPlatform(board)}
                    className={cx(
                      "relative flex items-center rounded-md text-xs transition-colors",
                      collapsed ? "mx-auto h-9 w-9 justify-center" : "h-8 w-full gap-2 px-2 text-left",
                      active
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                    )}
                  >
                    {active && (
                      <span className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-primary" aria-hidden />
                    )}
                    <BoardIcon board={board} className="h-4 w-4 shrink-0" />
                    {!collapsed && <span className="min-w-0 flex-1 truncate">{title}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {!collapsed && query.trim() && filtered.packs.length === 0 && filtered.platform.length === 0 && (
          <div className="mt-4 space-y-2 px-2" data-testid="facet-workbench-no-matches">
            <p className="text-xs text-muted-foreground">{t("facetWorkbench.noMatches")}</p>
            <button type="button" onClick={() => setQuery("")} className={GHOST_BTN}>
              <X className="h-3.5 w-3.5" aria-hidden />
              {t("facetWorkbench.clearSearch")}
            </button>
          </div>
        )}

        {collapsed && (filtered.packs.length > 0 || filtered.platform.length > 0) && (
          <div className="mt-2 border-t border-border pt-2" aria-hidden />
        )}

        {initialLoading && !collapsed && (
          <div className="mt-4 space-y-2 px-2" aria-hidden>
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-8 w-full" />
          </div>
        )}
      </nav>

      <div className={cx("shrink-0 border-t border-border", collapsed ? "space-y-1 p-1.5" : "space-y-1.5 p-3")}>
        <a
          href={workbenchLink("#/packs", linkMode)}
          title={t("facetWorkbench.market")}
          aria-label={t("facetWorkbench.market")}
          className={cx(
            "flex items-center rounded-md border border-border bg-background text-xs font-medium text-foreground hover:bg-accent",
            collapsed ? "mx-auto h-9 w-9 justify-center" : "h-8 gap-2 px-2",
          )}
        >
          <Store className="h-4 w-4 shrink-0" aria-hidden />
          {!collapsed && <span className="truncate">{t("facetWorkbench.market")}</span>}
        </a>
        <a
          href={workbenchLink(MYPACKS_VIEW_HASH, linkMode)}
          title={t("facetWorkbench.managePacks")}
          aria-label={t("facetWorkbench.managePacks")}
          className={cx(
            "flex items-center rounded-md text-xs text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            collapsed ? "mx-auto h-9 w-9 justify-center" : "h-8 gap-2 px-2",
          )}
        >
          <Package className="h-4 w-4 shrink-0" aria-hidden />
          {!collapsed && <span className="truncate">{t("facetWorkbench.managePacks")}</span>}
        </a>
      </div>
    </aside>
  );

  // ── Home ───────────────────────────────────────────────────────────────────
  const homeView = (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="facet-workbench-home-view">
      <div className="mx-auto w-full max-w-[1400px] space-y-8 px-4 py-6 md:px-8 md:py-8">
        <header className="space-y-3">
          <p className="font-mono text-xs uppercase tracking-wide text-muted-foreground">{host === "base" ? t("facetWorkbench.baseHomeEyebrow") : t("facetWorkbench.homeEyebrow")}</p>
          <h1 className="text-2xl font-semibold tracking-tight">{t("facetWorkbench.homeTitle")}</h1>
          <p className="max-w-3xl text-sm leading-6 text-muted-foreground">{t("facetWorkbench.homeSubtitle")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <a href={workbenchLink("#/packs", linkMode)} className={PRIMARY_BTN} data-testid="facet-workbench-home-market">
              <Store className="h-4 w-4" aria-hidden />
              {t("facetWorkbench.emptyAction")}
            </a>
            <a href={workbenchLink(MYPACKS_VIEW_HASH, linkMode)} className={GHOST_BTN} data-testid="facet-workbench-home-manage">
              <Package className="h-4 w-4" aria-hidden />
              {t("facetWorkbench.managePacks")}
            </a>
          </div>
        </header>

        {model.packWarning && (
          <p
            role="status"
            data-testid="facet-workbench-pack-warning"
            className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
          >
            {t("facetWorkbench.packsWarning", { reason: model.packWarning })}
          </p>
        )}

        <section className="space-y-3" data-testid="facet-workbench-home-packs">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">{t("facetWorkbench.packsSection")}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("facetWorkbench.packsSectionHint", { count: model.packs.length })}
              </p>
            </div>
          </div>
          {model.packs.length === 0 ? (
            <EmptyState
              title={t("facetWorkbench.emptyTitle")}
              hint={t("facetWorkbench.emptyHint")}
              action={
                <a href={workbenchLink("#/packs", linkMode)} className={PRIMARY_BTN}>
                  {t("facetWorkbench.emptyAction")}
                </a>
              }
            />
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {model.packs.map((pack) => (
                <article
                  key={pack.packId}
                  data-testid={`facet-workbench-home-pack-${pack.packId}`}
                  className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4"
                >
                  <div className="flex items-start gap-3">
                    <PackGlyph name={pack.name} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-sm font-semibold">{pack.name}</h3>
                        {pack.version != null && (
                          <span className="font-mono text-xs text-muted-foreground">v{pack.version}</span>
                        )}
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">
                        {pack.description || t("facetWorkbench.noDescription")}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {pack.boards.map((board) => (
                      <button
                        key={board.key}
                        type="button"
                        onClick={() => select({ kind: "pack", packId: pack.packId, view: { boardId: boardViewId(board) } })}
                        className="inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <BoardIcon board={board} className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        <span className="max-w-[13rem] truncate">{board.title}</span>
                      </button>
                    ))}
                  </div>
                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => select({ kind: "pack", packId: pack.packId, view: "overview" })}
                      className={PRIMARY_BTN}
                    >
                      <LayoutDashboard className="h-3.5 w-3.5" aria-hidden />
                      {t("facetWorkbench.openPack")}
                    </button>
                    <a href={workbenchLink(`#/packs/${encodeURIComponent(pack.packId)}`, linkMode)} className={GHOST_BTN}>
                      {t("facetWorkbench.packDetail")}
                    </a>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {t("facetWorkbench.viewsCount", { count: pack.boards.length })}
                    </span>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-3" data-testid="facet-workbench-home-platform">
          <div>
            <h2 className="text-base font-semibold">{t("facetWorkbench.platformSection")}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("facetWorkbench.platformSectionHint")}</p>
          </div>
          {model.platform.length === 0 ? (
            <p className="rounded-xl border border-border bg-card px-4 py-6 text-xs text-muted-foreground">
              {t("facetWorkbench.emptyPlatform")}
            </p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {model.platform.map((board) => {
                const title = boardTitle(board);
                const desc = boardDesc(board);
                return (
                  <button
                    key={board.key}
                    type="button"
                    onClick={() => openPlatform(board)}
                    data-testid={`facet-workbench-home-platform-${board.key}`}
                    className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-4 text-left hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground ring-1 ring-border">
                        <BoardIcon board={board} className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{title}</span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    </span>
                    <span className="line-clamp-2 text-xs leading-5 text-muted-foreground">
                      {desc || t("facetWorkbench.platformHint")}
                    </span>
                    <span className="mt-auto pt-1 text-xs text-muted-foreground">
                      {board.source === "builtin" ? t("facetWorkbench.sourceBuiltin") : boardProvider(board)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <p className="text-xs text-muted-foreground" data-testid="facet-workbench-provenance">
          {t("facetWorkbench.provenance", {
            sources: model.sources.join(", ") || "—",
            time: model.sampledAt ? new Date(model.sampledAt).toLocaleString() : "—",
          })}
        </p>
      </div>
    </div>
  );

  // ── Pack workspace ─────────────────────────────────────────────────────────
  const packHeader = activePack && !focusMode ? (
    <div className="shrink-0 border-b border-border bg-background">
      <>
          <nav
            aria-label={t("facetWorkbench.title")}
            data-testid="facet-workbench-breadcrumb"
            className="flex flex-wrap items-center gap-1.5 px-4 pt-3 text-xs text-muted-foreground md:px-6"
          >
            <button type="button" onClick={() => select({ kind: "home" })} className="rounded hover:text-foreground">
              {t("facetWorkbench.title")}
            </button>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            <span>{t("facetWorkbench.myPacks")}</span>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            <span className="truncate text-foreground">{activePack.name}</span>
          </nav>
          <div
            className="flex flex-wrap items-start justify-between gap-3 px-4 pb-3 pt-2 md:px-6"
            data-testid="facet-workbench-pack-header"
          >
            <div className="flex min-w-0 items-start gap-3">
              <PackGlyph name={activePack.name} size="lg" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-xl font-semibold tracking-tight">{activePack.name}</h1>
                  {activePack.version != null && (
                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                      v{activePack.version}
                    </span>
                  )}
                  {activePack.source && (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                      {activePack.source}
                    </span>
                  )}
                </div>
                <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">
                  {activePack.description || t("facetWorkbench.noDescription")}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <a
                href={workbenchLink(`#/packs/${encodeURIComponent(activePack.packId)}`, linkMode)}
                title={t("facetWorkbench.packDetail")}
                className={GHOST_BTN}
              >
                <Package className="h-3.5 w-3.5" aria-hidden />
                <span className="hidden lg:inline">{t("facetWorkbench.packDetail")}</span>
              </a>
              <button
                type="button"
                data-testid="facet-workbench-refresh"
                onClick={refreshCurrent}
                title={t("facetWorkbench.refresh")}
                className={GHOST_BTN}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                <span className="hidden lg:inline">{t("facetWorkbench.refresh")}</span>
              </button>
              <button
                type="button"
                data-testid="facet-workbench-focus"
                onClick={() => setFocusMode(true)}
                title={t("facetWorkbench.focusHint")}
                className={GHOST_BTN}
              >
                <Maximize2 className="h-3.5 w-3.5" aria-hidden />
                <span className="hidden lg:inline">{t("facetWorkbench.focus")}</span>
              </button>
              {onAskFacet && (
                <button
                  type="button"
                  data-testid="facet-workbench-ask"
                  onClick={askContext}
                  title={t("facetWorkbench.askFacet")}
                  className={GHOST_BTN}
                >
                  <MessageSquareText className="h-3.5 w-3.5" aria-hidden />
                  <span className="hidden lg:inline">{t("facetWorkbench.askFacet")}</span>
                </button>
              )}
            </div>
          </div>
          <div
            role="tablist"
            aria-label={t("facetWorkbench.statViews")}
            data-testid="facet-workbench-tabs"
            className="flex items-center gap-1 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:px-6"
          >
            <button
              type="button"
              role="tab"
              data-testid="facet-workbench-tab-overview"
              aria-selected={
                normalizedSelection.kind === "pack" && normalizedSelection.view === "overview"
              }
              onClick={() => select({ kind: "pack", packId: activePack.packId, view: "overview" })}
              className={cx(
                "shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
                normalizedSelection.kind === "pack" && normalizedSelection.view === "overview"
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t("facetWorkbench.overviewTab")}
            </button>
            {activePack.boards.map((board) => {
              const id = boardViewId(board);
              const active =
                normalizedSelection.kind === "pack" &&
                normalizedSelection.view !== null &&
                typeof normalizedSelection.view === "object" &&
                normalizedSelection.view.boardId === id;
              return (
                <button
                  key={board.key}
                  type="button"
                  role="tab"
                  data-testid={`facet-workbench-tab-${id}`}
                  aria-selected={active}
                  onClick={() => select({ kind: "pack", packId: activePack.packId, view: { boardId: id } })}
                  className={cx(
                    "shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
                    active
                      ? "border-primary text-primary"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {board.title}
                </button>
              );
            })}
            <span className="ml-auto hidden shrink-0 pl-3 text-xs text-muted-foreground lg:block">
              {t("facetWorkbench.tabCount", { count: activePack.boards.length })}
            </span>
          </div>
      </>
    </div>
  ) : null;

  const packOverview = activePack ? (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6" data-testid="facet-workbench-pack-overview">
      <div className="mx-auto max-w-5xl space-y-5">
        {focusMode && <h1 className="sr-only">{activePack.name}</h1>}
        <section className="rounded-xl border border-border bg-card p-5">
          <h2 className="text-base font-semibold">{t("facetWorkbench.overviewHeading")}</h2>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">{t("facetWorkbench.overviewNote")}</p>
          <dl className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
            {(
              [
                ["facetWorkbench.statSkills", activePack.skillCount],
                ["facetWorkbench.statAgents", activePack.agentCount],
                ["facetWorkbench.statToolkits", activePack.toolkitCount],
                ["facetWorkbench.statViews", activePack.boards.length],
              ] as const
            ).map(([labelKey, count]) => (
              <div key={labelKey} className="rounded-lg border border-border bg-background px-3 py-3">
                <dt className="text-xs text-muted-foreground">{t(labelKey)}</dt>
                <dd className="mt-1 text-xl font-semibold tabular-nums">{count}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="space-y-3">
          <h2 className="text-base font-semibold">{t("facetWorkbench.statViews")}</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {activePack.boards.map((board) => (
              <article
                key={board.key}
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4"
                data-testid={`facet-workbench-overview-board-${boardViewId(board)}`}
              >
                <div className="flex items-start gap-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground ring-1 ring-border">
                    <BoardIcon board={board} className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold">{board.title}</h3>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {activePack.name}
                      {activePack.version != null ? ` · v${activePack.version}` : ""}
                    </p>
                  </div>
                </div>
                <div className="mt-auto flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => select({ kind: "pack", packId: activePack.packId, view: { boardId: boardViewId(board) } })}
                    className={PRIMARY_BTN}
                  >
                    {t("facetWorkbench.openView")}
                  </button>
                  <a href={workbenchLink(board.href, linkMode)} target="_blank" rel="noreferrer" className={GHOST_BTN}>
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    {t("facetWorkbench.openNew")}
                  </a>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="rounded-xl border border-border bg-card p-5" data-testid="facet-workbench-about">
          <h2 className="text-base font-semibold">{t("facetWorkbench.aboutPack")}</h2>
          <dl className="mt-3 grid gap-3 text-xs md:grid-cols-3">
            <div>
              <dt className="text-muted-foreground">{t("facetWorkbench.packId")}</dt>
              <dd className="mt-0.5 break-all font-mono text-foreground">{activePack.packId}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("facetWorkbench.version")}</dt>
              <dd className="mt-0.5 text-foreground">
                {activePack.version != null ? `v${activePack.version}` : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("facetWorkbench.source")}</dt>
              <dd className="mt-0.5 text-foreground">{activePack.source ?? "—"}</dd>
            </div>
          </dl>
        </section>
      </div>
    </div>
  ) : null;

  // ── Platform workspace ─────────────────────────────────────────────────────
  const platformHeader = activePlatform && !focusMode ? (
    <div className="shrink-0 border-b border-border bg-background">
      <>
          <nav
            aria-label={t("facetWorkbench.title")}
            className="flex flex-wrap items-center gap-1.5 px-4 pt-3 text-xs text-muted-foreground md:px-6"
          >
            <button type="button" onClick={() => select({ kind: "home" })} className="rounded hover:text-foreground">
              {t("facetWorkbench.title")}
            </button>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            <span>{t("facetWorkbench.platform")}</span>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            <span className="truncate text-foreground">{boardTitle(activePlatform)}</span>
          </nav>
          <div className="flex flex-wrap items-start justify-between gap-3 px-4 pb-3 pt-2 md:px-6">
            <div className="flex min-w-0 items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground ring-1 ring-border">
                <BoardIcon board={activePlatform} className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-xl font-semibold tracking-tight">{boardTitle(activePlatform)}</h1>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                    {t("facetWorkbench.platformBadge")}
                  </span>
                </div>
                <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">
                  {boardDesc(activePlatform) || t("facetWorkbench.platformSubtitle")}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {activePlatform.openMode === "same-tab" ? (
                <button
                  type="button"
                  onClick={() => {
                    const target = workbenchLink(activePlatform.href, linkMode);
                    if (linkMode === "path") window.location.assign(target);
                    else window.location.hash = target;
                  }}
                  className={PRIMARY_BTN}
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                  {t("facetWorkbench.openInFacet")}
                </button>
              ) : (
                <a href={workbenchLink(activePlatform.href, linkMode)} target="_blank" rel="noreferrer" className={PRIMARY_BTN}>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                  {t("facetWorkbench.openPlatform")}
                </a>
              )}
              <button
                type="button"
                onClick={() => setFocusMode(true)}
                title={t("facetWorkbench.focusHint")}
                className={GHOST_BTN}
              >
                <Maximize2 className="h-3.5 w-3.5" aria-hidden />
                <span className="hidden lg:inline">{t("facetWorkbench.focus")}</span>
              </button>
              {onAskFacet && (
                <button type="button" onClick={askContext} title={t("facetWorkbench.askFacet")} className={GHOST_BTN}>
                  <MessageSquareText className="h-3.5 w-3.5" aria-hidden />
                  <span className="hidden lg:inline">{t("facetWorkbench.askFacet")}</span>
                </button>
              )}
            </div>
          </div>
      </>
    </div>
  ) : null;

  const platformBody = activePlatform ? (
    <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6" data-testid="facet-workbench-platform">
      <div className="mx-auto max-w-3xl space-y-4">
        {focusMode && <h1 className="sr-only">{boardTitle(activePlatform)}</h1>}
        <div className="flex items-start gap-3 rounded-xl border border-border bg-card p-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground ring-1 ring-border">
            <BoardIcon board={activePlatform} className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h2 className="text-base font-semibold">{boardTitle(activePlatform)}</h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              {boardDesc(activePlatform) || t("facetWorkbench.platformSubtitle")}
            </p>
            <p className="mt-2 text-xs text-muted-foreground">
              {activePlatform.source === "builtin" ? t("facetWorkbench.sourceBuiltin") : boardProvider(activePlatform)}
            </p>
          </div>
        </div>
        <div className="space-y-2 rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-semibold">{t("facetWorkbench.platformBodyTitle")}</h3>
          <p className="max-w-2xl text-xs leading-5 text-muted-foreground">
            {t("facetWorkbench.platformBodyHint", {
              provider: boardProvider(activePlatform),
              mode:
                activePlatform.openMode === "same-tab"
                  ? t("facetWorkbench.platformSameTab")
                  : t("facetWorkbench.platformNewTab"),
            })}
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-2">
            {activePlatform.openMode === "same-tab" ? (
              <button
                type="button"
                onClick={() => {
                  const target = workbenchLink(activePlatform.href, linkMode);
                  if (linkMode === "path") window.location.assign(target);
                  else window.location.hash = target;
                }}
                className={PRIMARY_BTN}
                data-testid="facet-workbench-platform-open"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                {t("facetWorkbench.openInFacet")}
              </button>
            ) : (
              <a
                href={workbenchLink(activePlatform.href, linkMode)}
                target="_blank"
                rel="noreferrer"
                className={PRIMARY_BTN}
                data-testid="facet-workbench-platform-open"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                {t("facetWorkbench.openPlatform")}
              </a>
            )}
            <button type="button" onClick={() => select({ kind: "home" })} className={GHOST_BTN}>
              {t("facetWorkbench.title")}
            </button>
            {onAskFacet && (
              <button type="button" onClick={askContext} className={GHOST_BTN}>
                <MessageSquareText className="h-3.5 w-3.5" aria-hidden />
                {t("facetWorkbench.askFacet")}
              </button>
            )}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("facetWorkbench.provenance", {
            sources: model.sources.join(", ") || "—",
            time: model.sampledAt ? new Date(model.sampledAt).toLocaleString() : "—",
          })}
        </p>
      </div>
    </div>
  ) : null;

  // Live runtime snapshot pushed into the sandboxed pack-dashboard iframe via
  // postMessage. The iframe has an opaque origin (CSP sandbox without
  // allow-same-origin), so it cannot call /api/* itself; the host is the only
  // place that can read these faces and hand the snapshot down.
  const runtimeSnapshot = useMemo<Record<string, unknown> | null>(() => {
    if (!activePack) return null;
    return {
      type: "facet:pack-runtime-v1",
      packId: activePack.packId,
      packName: activePack.name,
      packVersion: activePack.version ?? null,
      packSource: activePack.source ?? null,
      boardId: activeBoardId,
      installed: true,
      facet: healthPayload
        ? {
            ok: healthPayload.ok !== false,
            buildSha: healthPayload.buildSha ?? null,
            builtAt: healthPayload.builtAt ?? null,
          }
        : null,
      runtime:
        runtimePayload && runtimePayload.ok !== false
          ? {
              ok: true,
              generatedAt: runtimePayload.generatedAt ?? null,
              activeSha: runtimePayload.active?.sha ?? null,
              activeShort: runtimePayload.active?.short ?? null,
              pendingShort: runtimePayload.pending?.short ?? null,
              behind: runtimePayload.origin?.behind ?? null,
              upToDate: runtimePayload.origin?.upToDate === true,
              diskOk: runtimePayload.disk?.ok !== false,
              freeGb: typeof runtimePayload.disk?.freeGb === "number" ? runtimePayload.disk.freeGb : null,
              leaseCount: Array.isArray(runtimePayload.leases) ? runtimePayload.leases.length : null,
              staleLeases: typeof runtimePayload.staleLeases === "number" ? runtimePayload.staleLeases : null,
            }
          : null,
      actions: ["refresh-runtime", "open-runtime"],
      stats: {
        skills: activePack.skillCount,
        agents: activePack.agentCount,
        toolkits: activePack.toolkitCount,
        views: activePack.boards.length,
      },
      sampledAt: new Date().toISOString(),
    };
  }, [activePack, activeBoardId, healthPayload, runtimePayload]);

  // ── Canvas (embedded pack dashboard) ───────────────────────────────────────
  const canvas = activeBoard ? (
    <DashboardCanvas
      key={activeBoard.key}
      board={activeBoard}
      focusMode={focusMode}
      refreshNonce={refreshNonce}
      runtimeSnapshot={runtimeSnapshot}
      onRefresh={refreshCurrent}
      onRefreshRuntime={refreshRuntime}
      onFocus={() => setFocusMode(true)}
      onExitFocus={() => setFocusMode(false)}
      onAskFacet={onAskFacet ? askContext : undefined}
    />
  ) : null;

  // ── Error / loading / body selection ───────────────────────────────────────
  let body: ReactNode;
  if (fatalReason) {
    body = (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6" data-testid="facet-workbench-error">
        <div className="w-full max-w-xl space-y-3">
          <h1 className="sr-only">{t("facetWorkbench.title")}</h1>
          <ErrorState
            message={t("facetWorkbench.loadError", { reason: fatalReason })}
            onRetry={() => setReloadTick((n) => n + 1)}
            retryLabel={t("common.retry")}
          />
        </div>
      </div>
    );
  } else if (initialLoading) {
    body = (
      <div className="min-h-0 flex-1 overflow-hidden p-4 md:p-6" data-testid="facet-workbench-skeleton" aria-hidden>
        <div className="space-y-4">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-7 w-52" />
          <Skeleton className="h-4 w-full max-w-xl" />
          <div className="flex gap-2 pt-2">
            <Skeleton className="h-8 w-28" />
            <Skeleton className="h-8 w-32" />
          </div>
          <div className="grid gap-3 pt-4 lg:grid-cols-2">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        </div>
      </div>
    );
  } else if (normalizedSelection.kind === "home") {
    body = homeView;
  } else if (activePack) {
    body = (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="facet-workbench-pack">
        {packHeader}
        {normalizedSelection.kind === "pack" && normalizedSelection.view === "overview" ? packOverview : canvas}
      </div>
    );
  } else if (activePlatform) {
    body = (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="facet-workbench-platform-view">
        {platformHeader}
        {platformBody}
      </div>
    );
  } else {
    body = homeView;
  }

  const sourceBoundary = host === "base" && !focusMode ? (
    <div
      data-testid="facet-workbench-source-boundary"
      className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-4 py-1.5 text-[11px] leading-4 text-muted-foreground md:px-6"
    >
      <Database className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0">{t("facetWorkbench.baseBoundaryNote")}</span>
    </div>
  ) : null;

  return (
    <div
      className="flex h-full min-h-0 w-full overflow-hidden bg-background text-foreground"
      data-testid="facet-pack-workbench"
      data-host={host}
      data-focus={focusMode ? "1" : "0"}
      data-sidebar={collapsed ? "collapsed" : "expanded"}
    >
      {!focusMode && sidebar}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {sourceBoundary}
        {body}
      </div>
      {focusMode && !activeBoard && (
        <button
          type="button"
          data-testid="facet-workbench-exit-focus"
          onClick={() => setFocusMode(false)}
          title={t("facetWorkbench.focusHint")}
          className="fixed right-4 top-4 z-30 inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground shadow-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Minimize2 className="h-3.5 w-3.5" aria-hidden />
          {t("facetWorkbench.exitFocus")}
        </button>
      )}
    </div>
  );
}

// ── Embedded dashboard canvas ────────────────────────────────────────────────

interface DashboardCanvasProps {
  board: WorkbenchBoard;
  focusMode: boolean;
  refreshNonce: number;
  runtimeSnapshot: Record<string, unknown> | null;
  onRefresh: () => void;
  onRefreshRuntime: () => void;
  onFocus: () => void;
  onExitFocus: () => void;
  onAskFacet?: () => void;
}

function DashboardCanvas({
  board,
  focusMode,
  refreshNonce,
  runtimeSnapshot,
  onRefresh,
  onRefreshRuntime,
  onFocus,
  onExitFocus,
  onAskFacet,
}: DashboardCanvasProps) {
  const { t } = useTranslation();
  const [probe, setProbe] = useState<"loading" | "ready" | "error">("loading");
  const [probeError, setProbeError] = useState("");
  const [frameLoaded, setFrameLoaded] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  // Host-level live runtime chip. Custom (hand-written) pack dashboards do not
  // carry the generated live panel, so the canvas header shows the same
  // "FACET build / pending update / disk health" state for every board and
  // links straight to /runtime.
  const runtimeChip = (() => {
    if (!runtimeSnapshot) return null;
    const facet = (runtimeSnapshot.facet ?? null) as { ok?: boolean; buildSha?: string | null } | null;
    const runtime = (runtimeSnapshot.runtime ?? null) as {
      ok?: boolean;
      activeShort?: string | null;
      pendingShort?: string | null;
      upToDate?: boolean;
      diskOk?: boolean;
    } | null;
    const online = (facet !== null && facet.ok !== false) || runtime?.ok === true;
    const buildRaw = facet?.buildSha || runtime?.activeShort || "";
    const build = buildRaw ? String(buildRaw).slice(0, 12) : "";
    const pendingRaw = runtime?.pendingShort || "";
    const pending = pendingRaw ? String(pendingRaw).slice(0, 12) : "";
    const upToDate = runtime?.upToDate === true && !pending;
    const diskOk = runtime ? runtime.diskOk !== false : true;
    const status = !online
      ? t("facetWorkbench.runtimeOffline")
      : pending
        ? t("facetWorkbench.runtimePending", { sha: pending })
        : upToDate
          ? t("facetWorkbench.runtimeUpToDate")
          : !diskOk
            ? t("facetWorkbench.runtimeDiskWarn")
            : "";
    const state = !online ? "offline" : pending || !diskOk || (runtime && runtime.upToDate === false) ? "pending" : "live";
    return { online, build, status, state };
  })();

  // Same-origin preflight: a cold upstream can answer 503, which would
  // otherwise render as raw JSON inside the iframe. Probing first lets the
  // workbench show a real error state with a retry control, and warming the
  // upstream means the iframe load itself is fast once it is ready.
  useEffect(() => {
    void refreshNonce;
    const controller = new AbortController();
    setProbe("loading");
    setProbeError("");
    setFrameLoaded(false);
    (async () => {
      try {
        const res = await fetch(board.href, {
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(res.status === 503 ? "HTTP 503 · upstream cold start" : `HTTP ${res.status}`);
        }
        await res.text();
        if (!controller.signal.aborted) setProbe("ready");
      } catch (err) {
        if (controller.signal.aborted) return;
        setProbeError(err instanceof Error ? err.message : "network");
        setProbe("error");
      }
    })();
    return () => controller.abort();
  }, [board.href, refreshNonce]);

  // The iframe is sandboxed to an opaque origin, so the host hands it the
  // runtime snapshot via postMessage after each load and whenever the
  // snapshot changes (e.g. refresh). targetOrigin "*" is required because the
  // frame's origin is "null"; the payload contains only public read-face data.
  useEffect(() => {
    if (!frameLoaded || !runtimeSnapshot) return;
    iframeRef.current?.contentWindow?.postMessage(runtimeSnapshot, "*");
  }, [frameLoaded, runtimeSnapshot]);

  // Dashboard buttons post a narrow action whitelist back to the host. Only
  // messages from the embedded frame's own window are accepted.
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      const data = ev.data as { type?: string; action?: string } | null;
      if (!data || data.type !== "facet:workbench-action") return;
      if (data.action === "refresh-runtime") {
        onRefreshRuntime();
        return;
      }
      if (data.action === "open-runtime") {
        const opened = window.open("/runtime", "_blank");
        if (opened) opened.opener = null;
        else window.location.assign("/runtime");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onRefreshRuntime]);

  return (
    <div
      data-testid="facet-workbench-canvas"
      data-board={boardViewId(board)}
      className={cx(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card",
        focusMode ? "rounded-none border-0" : "m-3 rounded-xl border border-border md:m-4",
      )}
    >
      <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-3 py-2 md:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <LayoutDashboard className="h-4 w-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="truncate text-sm font-medium text-foreground">{board.title}</span>
              <span
                className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                title={t("facetWorkbench.viewHint")}
              >
                {t("facetWorkbench.embeddedView")}
              </span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {runtimeChip && (
            <a
              href="/runtime"
              target="_blank"
              rel="noreferrer"
              data-testid="facet-workbench-runtime-chip"
              data-state={runtimeChip.state}
              title={runtimeChip.status ? `${runtimeChip.status} · FACET ${runtimeChip.build || "—"}` : `FACET ${runtimeChip.build || "—"}`}
              className="inline-flex h-8 max-w-[240px] items-center gap-1.5 rounded-full border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                className={cx(
                  "h-1.5 w-1.5 shrink-0 rounded-full",
                  runtimeChip.state === "offline"
                    ? "bg-destructive"
                    : runtimeChip.state === "pending"
                      ? "bg-amber-500"
                      : "bg-emerald-500",
                )}
                aria-hidden
              />
              <span className="shrink-0">FACET</span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                {runtimeChip.build || "—"}
              </span>
              {runtimeChip.status && <span className="truncate">{runtimeChip.status}</span>}
            </a>
          )}
          <button
            type="button"
            data-testid="facet-workbench-canvas-refresh"
            onClick={onRefresh}
            title={t("facetWorkbench.refresh")}
            className={GHOST_BTN}
          >
            <RefreshCw className={cx("h-3.5 w-3.5", probe === "loading" && "animate-spin")} aria-hidden />
            <span className="hidden sm:inline">{t("facetWorkbench.refresh")}</span>
          </button>
          {onAskFacet && (
            <button
              type="button"
              onClick={onAskFacet}
              title={t("facetWorkbench.askFacet")}
              className={GHOST_BTN}
            >
              <MessageSquareText className="h-3.5 w-3.5" aria-hidden />
              <span className="hidden sm:inline">{t("facetWorkbench.askFacet")}</span>
            </button>
          )}
          <a href={board.href} target="_blank" rel="noreferrer" title={t("facetWorkbench.openNew")} className={GHOST_BTN}>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">{t("facetWorkbench.openNew")}</span>
          </a>
          {focusMode ? (
            <button
              type="button"
              data-testid="facet-workbench-exit-focus"
              onClick={onExitFocus}
              title={t("facetWorkbench.focusHint")}
              className={GHOST_BTN}
            >
              <Minimize2 className="h-3.5 w-3.5" aria-hidden />
              {t("facetWorkbench.exitFocus")}
            </button>
          ) : (
            <button
              type="button"
              data-testid="facet-workbench-canvas-focus"
              onClick={onFocus}
              title={t("facetWorkbench.focusHint")}
              className={GHOST_BTN}
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden />
              <span className="hidden sm:inline">{t("facetWorkbench.focus")}</span>
            </button>
          )}
        </div>
      </div>

      <div className="relative min-h-0 flex-1 bg-muted/20">
        {probe === "error" ? (
          <div className="flex h-full items-center justify-center p-6">
            <div className="w-full max-w-xl">
              <ErrorState
                message={t("facetWorkbench.loadError", { reason: probeError || "unknown" })}
                onRetry={onRefresh}
                retryLabel={t("common.retry")}
              />
            </div>
          </div>
        ) : (
          <>
            {(probe === "loading" || !frameLoaded) && (
              <div
                className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background/85"
                data-testid="facet-workbench-frame-loading"
              >
                <div className="h-5 w-5 animate-spin rounded-full border-2 border-border border-t-primary" aria-hidden />
                <p className="text-xs text-muted-foreground">{t("facetWorkbench.viewLoading")}</p>
              </div>
            )}
            {probe === "ready" && (
              <iframe
                key={`${board.href}-${refreshNonce}`}
                ref={iframeRef}
                src={board.href}
                title={board.title}
                data-testid="facet-workbench-frame"
                sandbox="allow-scripts allow-forms"
                referrerPolicy="no-referrer"
                onLoad={() => setFrameLoaded(true)}
                className="h-full w-full border-0 bg-background"
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}