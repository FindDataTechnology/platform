// Routes for the React SPA.
//
// Two kinds of surface, and the split is the whole point of the shell:
//   - Work surfaces (Chat, Knowledge, Agents, Bots, Trace) are nav tabs. You
//     come here to look at or produce something.
//   - Configuration lives in the Settings modal at /settings/:section. You come
//     to change a setting and leave — so it overlays rather than replaces, and
//     dismissing puts you back where you were.
// Legacy standalone config routes (/models, /mcp, /skills, /dashboard, and the
// older /extensions/*) redirect into their Settings section so bookmarks live.
//
// Code splitting: the chat surface (the product's primary view) stays in the
// eager entry chunk; every other page loads lazily on first navigation.

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Routes, Route, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PanelLeft } from "lucide-react";
import { packSurfaceAccess, registryFor, useChatStore } from "@platform/core";
import { listCacheClear, listCacheInvalidate } from "@/lib/listCache";
import { studioHref, isCrossOrigin } from "@/lib/studio-origin";
import { usePreviewStore } from "@/hooks/usePreviewStore";
import { RouteSkeleton } from "@/components/ui/route-skeleton";
import { useAuthStore } from "@/hooks/useAuth";
import { useWebSocket } from "@/hooks/useWebSocket";
import { Sidebar } from "@/components/Sidebar";
import { MobileTabBar } from "@/components/MobileTabBar";
import { CommandPalette } from "@/components/CommandPalette";
import { ShellErrorBoundary } from "@/components/ShellErrorBoundary";
import { LandingGate } from "@/components/LandingGate";
import { ToastHost } from "@/components/Toast";
import { ToastV2Host } from "@/components/ui/toast";
import { buildGMap, gKeyStep, type NavTarget } from "@/lib/gNav";
import { ChatPage } from "@/pages/ChatPage";
import { OfficeDocsPage } from "@/pages/OfficeDocsPage";
import { LoginPage } from "@/pages/LoginPage";
import { LegalPage } from "@/pages/LegalPage";
import { SettingsDialog } from "@/components/settings/SettingsDialog";
import { useSearchParams } from "react-router-dom";
import { settingsPath } from "@/components/settings/sections";
import { WanxingCopilotHost } from "@/components/WanxingCopilotHost";
import { useAppConfig } from "@/hooks/useAppConfig";
import { refreshAppConfig } from "@/lib/app-config-store";
import { Button } from "@/components/ui/button";

// The desktop nav rail has three states (openspec: shell-space-ownership, D1).
// The persistence key is the old boolean one — `"true"` still means "icon" — so
// no browser lands on a different rail after the upgrade.
type NavState = "expanded" | "icon" | "hidden";
const NAV_KEY = "sidebar.collapsed";
function readNavState(): NavState {
  try {
    const v = localStorage.getItem(NAV_KEY);
    if (v === "hidden") return "hidden";
    if (v === "true") return "icon";
    return "expanded";
  } catch {
    return "expanded";
  }
}
function writeNavState(state: NavState): void {
  try {
    localStorage.setItem(NAV_KEY, state === "icon" ? "true" : state);
  } catch {
    // Private-mode quota errors are non-fatal: the state still toggles.
  }
}

const WorkbenchPage = lazy(() =>
  import("@/pages/WorkbenchPage").then((m) => ({ default: m.WorkbenchPage })),
);
const FacetComponentsSentinel = lazy(() =>
  import("@/pages/FacetComponentsSentinel").then((m) => ({ default: m.FacetComponentsSentinel })),
);

const DocumentsPage = lazy(() =>
  import("@/pages/DocumentsPage").then((m) => ({ default: m.DocumentsPage })),
);
// W2 (add-supply-studio-migration): /studio route retired — the AgentStudioPage
// lazy import goes with it (the page module stays single-sourced for the facet
// host, web/ tree alias `@`).
const AgentMarketPage = lazy(() => import("@/pages/AgentMarketPage").then((m) => ({ default: m.AgentMarketPage })));
const WorkbenchRoute = lazy(() =>
  import("@/pages/WorkbenchRoute").then((m) => ({ default: m.WorkbenchRoute })),
);
// Pack Workbench + live dashboard board (shared with FACET): /dashboards and
// /dashboards/:key — one implementation in packages/core, Base passes path mode.
const PackWorkbenchPage = lazy(() =>
  import("@/pages/PackWorkbenchPage").then((m) => ({ default: m.PackWorkbenchPage })),
);
const BoardWorkbenchPage = lazy(() =>
  import("@/pages/BoardWorkbenchPage").then((m) => ({ default: m.BoardWorkbenchPage })),
);
const DomainsPage = lazy(() => import("@/pages/DomainsPage").then((m) => ({ default: m.DomainsPage })));
const DomainDetailPage = lazy(() => import("@/pages/DomainDetailPage").then((m) => ({ default: m.DomainDetailPage })));
const AbilityCatalogPage = lazy(() => import("@/pages/AbilityCatalogPage").then((m) => ({ default: m.AbilityCatalogPage })));
const AbilityPortfolioBoardPage = lazy(() => import("@/pages/AbilityPortfolioBoardPage").then((m) => ({ default: m.AbilityPortfolioBoardPage })));
const AbilityDetailPage = lazy(() => import("@/pages/AbilityDetailPage").then((m) => ({ default: m.AbilityDetailPage })));
// 智能体详情页（pack-detail-as-page）：pack-detail 从市场弹窗升为独立地址，
// 交易面（订阅/安装/部署/版本对比）全在这一页。
const AgentPackDetailPage = lazy(() =>
  import("@/pages/AgentPackDetailPage").then((m) => ({ default: m.AgentPackDetailPage })),
);
// 渠道 (restructure-yizuo-ia): the social-bot management surface left the
// Settings modal for primary navigation — answering on Telegram/飞书/企微/
// 公众号 is an outbound-communication work surface, not configuration.
const BotsPage = lazy(() => import("@/pages/BotsPage").then((m) => ({ default: m.BotsPage })));
const TuningPage = lazy(() => import("@/pages/TuningPage").then((m) => ({ default: m.TuningPage })));
// 待办 (openspec: owner-inbox): the cross-lane aggregation surface.
const InboxPage = lazy(() => import("@/pages/InboxPage").then((m) => ({ default: m.InboxPage })));
// 项目: the first-class container above a workspace path (chat-first IA). The
// page reads /api/projects + per-project overviews and opens a project in chat
// through the existing set_workspace contract.
const ProjectsPage = lazy(() => import("@/pages/ProjectsPage").then((m) => ({ default: m.ProjectsPage })));
// 智能体工作室 (add-agent-studio): the visual agent builder — one surface,
// four emit targets (D8 additive: entry from the agents page, v1).
const TraceDetailPage = lazy(() =>
  import("@/pages/TracePage").then((m) => ({ default: m.TraceDetailPage })),
);
const SharePage = lazy(() => import("@/pages/SharePage").then((m) => ({ default: m.SharePage })));
const TasksPage = lazy(() => import("@/pages/TasksPage").then((m) => ({ default: m.TasksPage })));
const FlowBoardPage = lazy(() => import("@/pages/FlowBoardPage").then((m) => ({ default: m.FlowBoardPage })));
// Tide board (facet-board-hardening): 壹座's read-only view of a facet
// deployment's tide ledger (config-driven endpoint VITE_TIDE_BOARD_URL).
const TideBoardPage = lazy(() => import("@/pages/TideBoardPage").then((m) => ({ default: m.TideBoardPage })));
// 交流中心 (add-facet-comm-center 1.2): agent_messages 的人面 — 读面投影 + 线程详情 +
// ack/reply/resolve。同一账本的第三张脸（CLI、回合注入、这一页），不新建消息面。
const CommCenterPage = lazy(() =>
  import("@/pages/CommCenterPage").then((m) => ({ default: m.CommCenterPage })),
);
// Product blueprint story board (story-driven-blueprint 6.1): the first real
// product surface written directly on the paradigm layer. `/blueprints` is
// already the Studio blueprint redirect (a different object), so the product
// blueprint keeps the directory name it lives under.
const BlueprintsPage = lazy(() => import("@/pages/BlueprintsPage").then((m) => ({ default: m.BlueprintsPage })));
const FleetPage = lazy(() => import("@/pages/FleetPage").then((m) => ({ default: m.FleetPage })));
const FleetsPage = lazy(() => import("@/pages/FleetsPage").then((m) => ({ default: m.FleetsPage })));
const FleetConsolePage = lazy(() =>
  import("@/pages/FleetConsolePage").then((m) => ({ default: m.FleetConsolePage })),
);
// Cross-user team directory (add-agent-team-directory): read-only discovery.
const TeamDirectoryPage = lazy(() =>
  import("@/pages/TeamDirectoryPage").then((m) => ({ default: m.TeamDirectoryPage })),
);
const MachinesPage = lazy(() => import("@/pages/MachinesPage").then((m) => ({ default: m.MachinesPage })));
// fold-blueprint-into-studio D2 (two-step retire): the old route redirects
// to the studio team mode. Step 2 executed 2026-10-31: the dead component is
// removed after hermetic e2e (my tree ≈ base) + blueprint regression 26/0 —
// the redirect itself stays and rides the rollout walkthrough.
// W2 redirects (add-supply-studio-migration 4.1/4.2): the creation surface
// lives on the supply domain now. The origin + href shape live in
// @/lib/studio-origin (one definition, shared with the market face and the
// fleet 来源蓝图 chip). Queries pass through untouched — ?doc= ids are
// migration-stable.
function StudioRouteRedirect({ params = {} }: { params?: Record<string, string> }) {
  const [sp] = useSearchParams();
  const merged = new URLSearchParams(sp);
  for (const [k, v] of Object.entries(params)) if (!merged.has(k)) merged.set(k, v);
  const q = merged.toString();
  const target = studioHref(q ? `?${q}` : "");
  const external = isCrossOrigin(target);
  // <Navigate> takes in-app paths only: an absolute URL is read as a path and
  // the shell lands on the catch-all error face (live 2026-11-08, /studio?doc=…
  // → 页面加载出了问题). Cross-origin targets therefore replace the document.
  useEffect(() => {
    if (external) window.location.replace(target);
  }, [external, target]);
  if (external) return null;
  return <Navigate to={target} replace />;
}
const ResourcesPage = lazy(() =>
  import("@/pages/ResourcesPage").then((m) => ({ default: m.ResourcesPage })),
);

// /packs → the merged 智能体市场 surface (restructure-yizuo-ia). The old page's
// two tabs map 1:1 onto the market surface's tabs, and every other query
// parameter rides along — the facet Studio's `deployCastPack=` handoff lands on
// the market tab's detail dialog exactly as before.
function PacksRedirect() {
  const [sp] = useSearchParams();
  const merged = new URLSearchParams(sp);
  const tab = merged.get("tab");
  if (tab !== "market" && tab !== "mine") merged.delete("tab");
  const q = merged.toString();
  return <Navigate to={`/agents${q ? `?${q}` : "?tab=market"}`} replace />;
}
const MemoryPage = lazy(() => import("@/pages/MemoryPage").then((m) => ({ default: m.MemoryPage })));
const ExternalServicePage = lazy(() =>
  import("@/pages/EmbeddedServicePages").then((m) => ({ default: m.ExternalServicePage })),
);
const AppCenterPage = lazy(() => import("@/pages/AppCenterPage").then((m) => ({ default: m.AppCenterPage })));
const BoardsPage = lazy(() => import("@/pages/BoardsPage").then((m) => ({ default: m.BoardsPage })));
const ZhiyuPage = lazy(() => import("@/pages/ZhiyuPage").then((m) => ({ default: m.ZhiyuPage })));
const ZhiyuRoomPage = lazy(() => import("@/pages/ZhiyuRoomPage").then((m) => ({ default: m.ZhiyuRoomPage })));
// Lazy: pulls livekit-client (~150-180 KB gzip) into its OWN chunk, never the main bundle.
const MeetingRoomPage = lazy(() => import("@/pages/MeetingRoomPage").then((m) => ({ default: m.MeetingRoomPage })));
const ZhiyuEmbedPage = lazy(() => import("@/pages/ZhiyuEmbedPage").then((m) => ({ default: m.ZhiyuEmbedPage })));
// recruitment-local-executor §7: the 投递读面 route (gated job cards, confirm
// modal, result states, device status). Reachable by URL; the nav entry is
// only wired once the recruitment domain ships.
const RecruitmentPage = lazy(() => import("@/pages/RecruitmentPage").then((m) => ({ default: m.RecruitmentPage })));
const CopilotDock = lazy(() => import("@/components/CopilotDock").then((m) => ({ default: m.CopilotDock })));
// The preview drawer is code-split for the same reason as the pages above, and
// one more: a session that never previews a file should not download the
// renderers (mammoth among them).
const PreviewDrawer = lazy(() => import("@/components/preview/PreviewDrawer"));

export default function App() {
  const auth = useAuthStore();
  const config = useAppConfig();
  // Built-in entry surfaces are pack-declared (builtin-surface-graduation):
  // `knowledge`, `memory`, `zhiyu` are mounted only when an installed pack
  // declares the matching nav surface. An older server ships no `declared`
  // list ⇒ treat them as present so pre-change behavior holds. The server
  // already gates `resolvedLayout.nav`; this gates the ROUTES so an uninstall
  // unmounts them. The /zhiyu/embed|join visitor lanes return before this
  // gate and are never affected.
  const navDeclared = (slug: string) =>
    !config.resolvedLayout || // older server: no declared list ⇒ keep mounted
    (config.resolvedLayout.declared ?? []).some(
      (d) => d.container === "nav" && d.slug === slug,
    );
  const knowledgeDeclared = navDeclared("knowledge");
  const memoryDeclared = navDeclared("memory");
  const zhiyuDeclared = navDeclared("zhiyu");
  // A live backend must reveal its pack-declared face even when no pack
  // declares it: gating the route on the declaration alone locks the data
  // behind an unmountable face. Older servers omit the capability flags.
  const knowledgeAccess = packSurfaceAccess(knowledgeDeclared, config.documentsEnabled);
  const memoryAccess = packSurfaceAccess(memoryDeclared, config.memoryEnabled);
  // The socket identity is fixed at upgrade. Reconnecting when the trusted
  // identity changes is what lets optional SSO swap the anonymous socket for
  // an identity-scoped one (and back on sign-out).
  const identityKey = auth.authenticated
    ? `fwd:${auth.email ?? ""}`
    : auth.ssoAuthenticated
      ? `sso:${auth.ssoEmail ?? ""}`
      : "";
  const authEnabled = auth.mode === "forward_auth" || auth.mode === "logto";
  const { send } = useWebSocket(
    !auth.loading && (!authEnabled || auth.authenticated),
    identityKey,
  );
  const { t } = useTranslation();
  const toggleAllGroups = useChatStore((s) => s.toggleAllGroups);
  const previewOpen = usePreviewStore((s) => s.target !== null);
  const location = useLocation();
  const navigate = useNavigate();
  // Off-canvas nav drawer (below md the 240px rail would starve the content
  // column to a sliver — the drawer restores it without a second layout).
  const [navOpen, setNavOpen] = useState(false);
  // Desktop rail state (md+): expanded (240px) → icon (56px) → hidden (0px).
  //
  // Hidden is the third state shell-space-ownership adds: every page was paying
  // a permanent column no matter what it showed, and there was no way to give
  // the whole width back to the content. Icon is the old "collapsed" state —
  // the persistence key keeps its name and only widens its value set, so a
  // browser that stored "true" lands on the icon rail it saw yesterday.
  //
  // Lazy initializer: the first commit is already in the saved state (no flash).
  const [navState, setNavState] = useState<NavState>(() => readNavState());
  const navCollapsed = navState === "icon";
  // The last non-expanded state, for ⌘B's expand↔collapse pair.
  const lastCollapsedRef = useRef<Exclude<NavState, "expanded">>("icon");
  // Transient expansion of the collapsed icon rail is deliberately absent:
  // hover only offers tooltips, and expansion is the pin control or ⌘B.
  useEffect(() => {
    void auth.refresh();
  }, [auth.refresh]);

  // List-cache wiring (openspec: polish-web-surfaces, web-list-surfaces). The
  // catalog is role-filtered per user, so the cache must never cross identities:
  // clear it whenever the authenticated identity changes. window-focus
  // revalidation lives in the hook itself.
  const catalogVersion = useChatStore((s) => s.catalogVersion);
  // `identityKey` is the deliberate trigger — an identity switch invalidates
  // everything cached for the previous one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: identityKey is the trigger, not an input; the hook reads nothing else.
  useEffect(() => {
    listCacheClear();
    // Identity switches invalidate the config too: the anonymous boot read comes
    // from the gateway, which omits cell-only fields (memoryEnabled — see
    // fix-config-auth-refresh); only the authenticated read carries them.
    void refreshAppConfig();
  }, [identityKey]);
  // `catalog_changed` (cloud catalog edits, install/uninstall/import of packs)
  // invalidates the catalog read so live edits show up without a manual reload,
  // and refetches the layout: pack-declared nav entries/routes are derived from
  // the installed set server-side, so the cached copy is stale (declared-surface-
  // freshness). The refetch never broadcasts, so this cannot re-enter.
  useEffect(() => {
    if (catalogVersion === 0) return;
    listCacheInvalidate("catalog");
    void refreshAppConfig();
  }, [catalogVersion]);

  const authReady = !auth.loading;
  const loginRequired = authEnabled && !auth.authenticated;

  const setNav = useCallback((next: NavState) => {
    if (next !== "expanded") lastCollapsedRef.current = next;
    writeNavState(next);
    setNavState(next);
  }, []);

  // ⌘B / Ctrl+B: expanded ↔ the last collapsed state; from hidden, straight to
  // expanded (hidden has no header control, so this is one of its two ways back).
  const toggleNavCollapsed = useCallback(() => {
    setNav(navState === "expanded" ? lastCollapsedRef.current : "expanded");
  }, [navState, setNav]);

  // Ctrl/Cmd + O toggles all activity groups (the master collapse; was
  // thinking blocks — see chat-activity-collapse).
  // Ctrl/Cmd + , opens Settings — the universal shortcut for it.
  // Ctrl/Cmd + B toggles the desktop nav rail (the convention most tools share).
  // g-prefix navigation (web-operate-states 4.3): press-and-release "g", then a
  // surface slug's first letter inside the window — g c jumps to chat. Inputs
  // are exempt (typing "g" in the composer must never navigate).
  const gTargets = useMemo<NavTarget[]>(
    () => registryFor("nav").map((e) => ({ slug: e.slug, path: `/${e.slug}` })),
    [],
  );
  const gMap = useMemo(() => buildGMap(gTargets), [gTargets]);
  const gStateRef = useRef<{ gAt: number | null }>({ gAt: null });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (!(e.ctrlKey || e.metaKey) && !e.altKey) {
        const step = gKeyStep(gStateRef.current, Date.now(), e.key, gMap);
        gStateRef.current = step.next;
        if (step.goto) {
          e.preventDefault();
          navigate(step.goto);
        }
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === "o") {
        e.preventDefault();
        toggleAllGroups();
      } else if (e.key === ",") {
        e.preventDefault();
        // Already open? The modal owns its section state; do not stack.
        if (location.pathname.startsWith("/settings")) return;
        navigate(settingsPath("general"), { state: { backgroundLocation: location } });
      } else if (e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleNavCollapsed();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleAllGroups, navigate, location, toggleNavCollapsed, gMap]);
  // Below-md nav drawer: Escape dismisses it without reaching the page behind
  // (the backdrop already handles pointer dismissal).
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setNavOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navOpen]);
  if (!authReady) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background text-foreground" data-page-state="loading">
        <div className="text-sm text-muted-foreground">{t("common.loading")}</div>
      </div>
    );
  }

  if (auth.mode === null) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background p-6 text-center" data-page-state="error" data-testid="auth-error">
        <div>
          <p className="text-sm font-medium text-destructive">{t("login.loadFailed", { error: auth.error })}</p>
          <Button variant="bare"
            type="button"
            onClick={() => void auth.refresh()}
            className="mt-4 min-h-11 rounded-md bg-primary-deep px-4 py-2 text-sm font-medium text-primary-foreground"
          >
            {t("chat.retry")}
          </Button>
        </div>
      </div>
    );
  }

  // 副驾退场闸的挂载点必须在任何早返回之前（2026-11-18 生产实测）：
  // WanxingCopilotHost 只读 location、无 props/context/登录态依赖，但原先挂在下
  // 面的主布局里——而 `loginRequired` 分支（下一条 if）会提前 return <LoginPage />，
  // 组件根本不渲染 ⇒ 闸不跑 ⇒ /login 上万星圆钮仍可见。
  // 提在这里是纯位置调整：零逻辑改动，且对 /share、/zhiyu 访客车道同样生效
  // （那两个分支也应退场，判定在 shouldMountWanxingCopilot 里）。
  const copilotHost = <WanxingCopilotHost />;

  // The public share view is exempt from EVERY auth posture: an anonymous
  // recipient opening /share/:token must land on the shared session whether
  // the deployment gates logins or not (openspec: add-session-share). It
  // renders standalone — no rail, no websocket — and talks only to the
  // gateway's public share endpoint.
  if (authReady && location.pathname.startsWith("/share/")) {
    return (
      <>
        {copilotHost}
        <Suspense fallback={<RouteSkeleton />}>
          <SharePage />
        </Suspense>
      </>
    );
  }

  // Zhiyu visitor lanes (add-zhiyu-website-embed): the widget iframe shell and
  // the join-link full page render STANDALONE — guests hold no platform login,
  // and the host-page rail would be nonsense inside an iframe.
  if (location.pathname.startsWith("/zhiyu/embed/") || location.pathname.startsWith("/zhiyu/join/")) {
    return (
      <>
        {copilotHost}
        <Suspense fallback={<RouteSkeleton />}>
          <ZhiyuEmbedPage />
        </Suspense>
      </>
    );
  }

  if (loginRequired) {
    if (location.pathname !== "/login") return <Navigate to={`/login${location.search}`} replace />;
    return (
      <>
        {copilotHost}
        <LoginPage />
      </>
    );
  }

  if (location.pathname === "/login") {
    // Cross-domain deploy handoff (add-supply-studio-migration 2.2): facet
    // Studio's 部署团队 sends us to /login?deployCastPack=<id>&v=<n>, and the
    // SSO callback returns to that same URL with the session cookie already
    // set. Bouncing unconditionally to /chat dropped the pack id and the
    // handoff dead-ended on the chat home (live 2026-11-08).
    const params = new URLSearchParams(location.search);
    // A domain entry outranks every default landing: the whole point is to
    // arrive at that domain's guide, not the role's generic home.
    if (params.get("domain")) {
      return <Navigate to={`/chat?${params.toString()}`} replace />;
    }
    if (params.get("deployCastPack")) {
      // Lands on the merged 智能体市场 surface directly (restructure-yizuo-ia):
      // /packs redirects there anyway, so going through it only adds a hop. The
      // handoff query rides verbatim — the surface defaults to its market tab.
      return <Navigate to={`/agents?${params.toString()}`} replace />;
    }
    // Just-authenticated is a FIRST visit (add-role-landing-board): the
    // identity is now known, so the role's landing applies. Falling back to
    // /chat here would defeat the whole feature for every user who signs in
    // rather than landing on a bookmarked deep link.
    return <LandingGate />;
  }

  // The modal renders over whatever the user was looking at. On a direct load
  // of /settings/* there is no background, so /chat stands in — the same
  // resolution `/` and unmatched paths already use.
  const state = location.state as { backgroundLocation?: typeof location } | null;
  const settingsOpen = location.pathname.startsWith("/settings");
  const backgroundLocation = state?.backgroundLocation;
  const routedLocation = settingsOpen
    ? (backgroundLocation ?? { ...location, pathname: "/chat", search: "", hash: "" })
    : location;
  const backgroundPath = backgroundLocation
    ? `${backgroundLocation.pathname}${backgroundLocation.search ?? ""}`
    : "/chat";

  return (
    <div className="flex h-dvh overflow-hidden bg-background text-foreground" data-page-state="ready">
      <CommandPalette />
      {/* md+: the permanent rail — 240px expanded, a 56px icon rail, or fully
          hidden. Hovering the icon rail only offers the entry's label as a
          tooltip; expansion is explicit (the rail's pin or Ctrl/Cmd+B), so a
          pointer merely passing over the edge never reflows or covers the
          content. Hidden renders no rail and no border, so the content column
          takes the whole viewport; the recall control lives in the content
          header, not floating over it. */}
      <div
        className={`relative hidden shrink-0 md:block ${
          navState === "expanded" ? "w-[240px]" : navState === "icon" ? "w-14" : "w-0"
        }`}
        data-nav={navState}
      >
        {navState !== "hidden" && (
          <div
            className={`absolute inset-y-0 left-0 z-40 h-full ${navState === "expanded" ? "w-[240px]" : "w-14"}`}
          >
            <Sidebar
              send={send}
              collapsed={navCollapsed}
              onPin={navState === "icon" ? () => setNav("expanded") : undefined}
              onCollapse={navState === "expanded" ? () => setNav("icon") : undefined}
              onHide={() => setNav("hidden")}
            />
          </div>
        )}
      </div>
      {/* The only way back out of the hidden rail. Same placement and visual as
          the below-md drawer toggle; the content header reserves its gutter
          (PageShell, driven by data-nav on this wrapper) so it never covers
          a page title. */}
      {navState === "hidden" && (
        <Button variant="bare"
          type="button"
          onClick={() => setNav("expanded")}
          aria-label={t("nav.recall")}
          title={t("nav.recall")}
          data-testid="nav-recall"
          className="fixed left-2 top-2 z-30 hidden h-11 w-11 items-center justify-center rounded-md border border-border bg-card text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground md:flex"
        >
          <PanelLeft className="h-4 w-4" aria-hidden="true" />
        </Button>
      )}
      {/* Below md, every surface that is NOT chat needs its own way into the
          drawer: the chat header carries the toggle, but the market / tuning /
          channels pages had none at all, so a narrow window stranded the user
          on whatever page they were on (measured 2026-11-09 at 640px: sidebar
          gone, no affordance). One shell-level control covers them all. */}
      {!navOpen && !location.pathname.startsWith("/chat") && (
        <Button variant="bare"
          type="button"
          onClick={() => setNavOpen(true)}
          aria-label={t("nav.openMenu")}
          title={t("nav.openMenu")}
          data-testid="nav-drawer-open"
          className="fixed left-2 top-2 z-30 h-11 w-11 items-center justify-center rounded-md border border-border bg-card text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground md:hidden"
        >
          <PanelLeft className="h-4 w-4" aria-hidden="true" />
        </Button>
      )}
      {/* Below md: the same rail as an overlay drawer. Backdrop click dismisses. */}
      {navOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-scrim md:hidden"
            onClick={() => setNavOpen(false)}
            aria-hidden="true"
          />
          <div
            className="fixed inset-y-0 left-0 z-50 w-[240px] md:hidden"
            data-testid="nav-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={t("nav.openMenu")}
          >
            <Sidebar send={send} onNavigate={() => setNavOpen(false)} />
          </div>
        </>
      )}
      <div
        className={`group relative flex min-w-0 flex-1 flex-col ${
          // Reserve the fixed tab bar's height on phones (chat excluded: its
          // composer already sits at the bottom edge and the bar hides there).
          location.pathname.startsWith("/chat")
            ? ""
            : "pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0"
        }`}
        data-nav={navState}
      >
        {/* Inner render boundary (openspec: harden-spa-shell-resilience): a
            route-level crash or a stale-shell chunk failure degrades the
            CONTENT area only — the rail and nav above stay alive. */}
        <ShellErrorBoundary><Suspense fallback={<RouteSkeleton />}>
          <Routes location={routedLocation}>
            {/* Landing (add-role-landing-board): the server resolved WHERE this
                user starts; the gate adds only the board-credential check it
                cannot make. Unmatched paths land the same way, so a stale
                bookmark cannot bypass the role's first screen. */}
            <Route path="/" element={<LandingGate />} />
            {/* 工作台首页 (redesign-tide-workbench D2): the default landing and the
                five-zone IA's first door. All legacy routes below stay valid. */}
            <Route path="/workbench" element={<WorkbenchPage />} />
            <Route path="/dashboards" element={<PackWorkbenchPage />} />
            <Route path="/dashboards/:key" element={<BoardWorkbenchPage />} />
            {/* One route with an OPTIONAL session param: navigating /chat ↔
                /chat/:id must NOT remount ChatPage — a remount re-runs the
                deep-link effect, which re-sends switch_session and fights the
                server's session_loaded broadcasts (turns clobbered to zero). */}
            <Route
              path="/chat/:sessionId?"
              element={<ChatPage send={send} onToggleNav={() => setNavOpen((v) => !v)} />}
            />

            {/* Work surfaces — the nav tabs. Bots and Trace were demoted to
                Settings sections (channels / diagnostics); the former page
                routes redirect so bookmarks keep resolving. /trace/:turnId
                stays a top-level page — chat turn deep links land on it. */}
            <Route path="/projects" element={<ProjectsPage send={send} />} />
            <Route path="/inbox" element={<InboxPage />} />
            <Route path="/knowledge" element={knowledgeAccess.route ? <DocumentsPage send={send} /> : <Navigate to="/chat" replace />} />
            <Route path="/resources" element={<ResourcesPage send={send} />} />
            <Route path="/memory" element={memoryAccess.route ? <MemoryPage /> : <Navigate to="/chat" replace />} />
            <Route path="/agents" element={<AgentMarketPage />} />
            <Route path="/domains" element={<DomainsPage />} />
            <Route path="/domains/:id" element={<DomainDetailPage />} />
            <Route path="/abilities" element={<AbilityCatalogPage />} />
            <Route path="/abilities/board" element={<AbilityPortfolioBoardPage />} />
            <Route path="/abilities/:abilityId" element={<AbilityDetailPage />} />
            {/* 招聘投递读面（recruitment-local-executor §7）：设备在线 + write_enabled + 来源开启才显示投递按钮 */}
            <Route path="/recruitment" element={<RecruitmentPage />} />
            {/* Must come after nothing and match longer than /agents: the
                detail is a page address, shareable and reloadable. */}
            <Route path="/agents/:packId" element={<AgentPackDetailPage />} />
            {/* 装包深链靶 (restructure-yizuo-ia): the pack surface merged INTO
                /agents, so /packs redirects into the matching tab and keeps
                every other query param (`deployCastPack=` handoff included). */}
            <Route path="/packs" element={<PacksRedirect />} />
            {/* 渠道 (restructure-yizuo-ia): nav work surface; the old Settings
                address and /bots redirect here (settings-surface). */}
            <Route path="/channels" element={<BotsPage />} />
            {/* 原生调优面 (add-supply-studio-migration 4.4): tuning leaves the
                dissolved four-zone facade — same candidate-review behavior,
                its own doorway (skill-self-evolution contract untouched). */}
            <Route path="/tuning" element={<TuningPage />} />
            <Route path="/apps" element={<AppCenterPage />} />
            <Route path="/bots" element={<Navigate to="/channels" replace />} />
            <Route path="/trace" element={<Navigate to={settingsPath("diagnostics")} replace />} />
            <Route path="/trace/:turnId" element={<TraceDetailPage />} />
            <Route path="/tasks" element={<TasksPage send={send} />} />
            {/* Task flow (add-task-flow): the arrange-and-sign-off board. A
                SEPARATE surface from /tasks on purpose — /tasks manages
                schedules, this decides what counts as done. */}
            <Route path="/flows" element={<FlowBoardPage />} />
            {/* Tide board (facet-board-hardening): read-only tide ledger view,
                config-driven (VITE_TIDE_BOARD_URL); shows 未接入 when unset. */}
            <Route path="/tide" element={<TideBoardPage />} />
            {/* 交流中心 (add-facet-comm-center 1.2): the ledger's human face.
                `?id=` selects a message (MasterDetail's fallback param form), so
                /comm stays ONE route and a refresh keeps the open thread. */}
            <Route path="/comm" element={<CommCenterPage />} />
            {/* Product blueprint story board (story-driven-blueprint): story-level
                acceptance, rendered from the aggregator's board snapshot. */}
            <Route path="/product-blueprints" element={<BlueprintsPage />} />
            {/* Desktop Wanxing fleet console (add-desktop-fleet-console): the
                seat's live snapshot + the public catalog, read-only via the
                cell's proxy lane. */}
            <Route path="/fleet" element={<FleetPage />} />
            {/* Agent fleets (agent-fleet-core + agent-fleet-templates): the
                organization layer and its cockpit — /fleets/:id IS the cockpit
                (single-page merge, D6). */}
            <Route path="/fleets" element={<FleetsPage />} />
            <Route path="/fleets/:fleetId" element={<FleetsPage />} />
            {/* Team console (add-pack-console): the team's own face — the blocks
                its pack declared, read-only. The facet share page mounts the
                same component with surface="share". */}
            <Route path="/fleets/:fleetId/console" element={<FleetConsolePage />} />
            {/* Cross-user directory (add-agent-team-directory 4.1): the third
                view of the teams nav. Path-based so a card is linkable; the
                cockpit's /fleets/:fleetId deep links are untouched. */}
            <Route path="/teams/directory" element={<TeamDirectoryPage />} />

            {/* Machines console (add-unified-fleet-console): steward-paired
                machines, derived health, desired-state editing. Read-mostly:
                edits land in the cloud desired set; machines pull and apply. */}
            <Route path="/machines" element={<MachinesPage />} />

            {/* 蓝图构造间/智能体工作室 (add-blueprint-studio + add-agent-studio)
                RETIRED (add-supply-studio-migration 4.1, W2): /studio 退役为
                供给域重定向 — query 原样透传（?doc= 文档 id 跨迁移稳定，回归钉
                在 e2e）。构建面唯一宿主=供给域 Studio（facet）。 */}
            <Route path="/studio" element={<StudioRouteRedirect />} />

            <Route path="/blueprints" element={<StudioRouteRedirect params={{ from: "blueprint" }} />} />

            {/* 万星·智语 (add-zhiyu-room): rooms list + the room itself. */}
            <Route path="/zhiyu" element={zhiyuDeclared ? <ZhiyuPage /> : <Navigate to="/chat" replace />} />
            <Route path="/zhiyu/:roomId" element={zhiyuDeclared ? <ZhiyuRoomPage /> : <Navigate to="/chat" replace />} />
            {config.meeting?.enabled ? <Route path="/meetings/:meetingId" element={<MeetingRoomPage />} /> : null}

            {/* Line boards (add-line-boards-and-action-gate): /boards/:line renders
                a board for each integrated product line (facet/wanxing). */}
            <Route path="/boards/:line" element={<BoardsPage />} />

            <Route path="/office" element={<OfficeDocsPage />} />
            <Route path="/sentinel/facet-components" element={<FacetComponentsSentinel />} />
            {/* Workbench runtime (add-workbench-runtime): spec-driven board, same spec dir as FACET. */}
            <Route path="/workbench/:specId" element={<WorkbenchRoute />} />
            <Route path="/documents" element={<Navigate to={knowledgeAccess.route ? "/knowledge" : "/chat"} replace />} />
            <Route path="/external/:appId" element={<ExternalServicePage />} />

            {/* 法务文本 (add-legal-doc-entry-points): 用户协议 / 隐私政策 */}
            <Route path="/legal/terms" element={<LegalPage docType="terms" />} />
            <Route path="/legal/privacy" element={<LegalPage docType="privacy" />} />

            {/* Configuration moved into the Settings modal. These redirects
                keep existing deep links and bookmarks resolving. */}
            <Route path="/models" element={<Navigate to={settingsPath("models")} replace />} />
            {/* unify-material-market: tools/skills moved out of Settings into the
                materials market. These stay as route-level redirects (the modal
                must never open for them). */}
            <Route path="/mcp" element={<Navigate to="/agents?tab=tools" replace />} />
            <Route path="/skills" element={<Navigate to="/agents?tab=skills" replace />} />
            <Route path="/extensions" element={<Navigate to="/agents?tab=tools" replace />} />
            <Route path="/extensions/mcp" element={<Navigate to="/agents?tab=tools" replace />} />
            <Route
              path="/extensions/skills"
              element={<Navigate to="/agents?tab=skills" replace />}
            />
            <Route path="/dashboard" element={<Navigate to={settingsPath("status")} replace />} />

            <Route path="*" element={<LandingGate />} />
          </Routes>
        </Suspense></ShellErrorBoundary>
        <ToastHost />
        {/* Toast v2 (web-design-system): the queued multi-severity host. Mounted
            once at the root; page wiring moves onto showToast() in batch ③.
            closeLabel is locale-supplied so the primitive carries no strings. */}
        <ToastV2Host closeLabel={t("common.close")} />
      </div>

      {/* 万星跨线副驾的退场闸。它必须同时挂在「早返回」分支与这里的主布局：
          早返回分支（/login、/share、/zhiyu 访客车道）拿的是同一份 copilotHost，
          而**登录后的所有正常页面走的是这个 return**——2026-11-20 生产实测，
          这里漏挂的直接后果是 /chat 上万星 loader 注入的 420×80 iframe 一直
          压在发送按钮上（elementFromPoint 命中 IFRAME，鼠标点不动发送；
          键盘回车仍可发，所以问题很隐蔽）。守卫 dispatch 的结论由
          shouldMountWanxingCopilot 给出：/chat 本就该退场。 */}
      {copilotHost}

      {/* Copilot dock (add-line-boards-and-action-gate): iframe dock.
          Its entry is now page-held (scope-copilot-dock-to-line-surfaces) —
          only line-context surfaces mount <CopilotDockTrigger />, so there is
          no global floating button competing with the 万星 copilot.
          `send` restores the main chat's agent when the dock closes
          (copilot-dock-focused-preset). */}
      <Suspense fallback={null}>
        <CopilotDock send={send} navCollapsed={navState !== "expanded"} />
      </Suspense>

      {/* File preview overlays the shell instead of replacing a region, so the
          chat (and its socket) stays mounted while a file is open. */}
      {previewOpen && (
        <Suspense fallback={null}>
          <PreviewDrawer />
        </Suspense>
      )}

      {/* Phone primary navigation (mobile-clients#S-mobile-shell-one-nav): the
          same four registry surfaces the rail names, one tap away at the thumb
          edge. Below md only; /chat opts out because the composer owns that
          edge. The bar is fixed, so the content column reserves its height —
          otherwise the last row of every page sits underneath it. */}
      <MobileTabBar onMore={() => setNavOpen(true)} />

      {settingsOpen && (
        <Routes>
          <Route
            path="/settings"
            element={<Navigate to={settingsPath("general")} replace state={location.state} />}
          />
          {/* Retired sections redirect into the builder hub (their surfaces
              moved there): presets → the Creations area, packs → the Supply
              area. The legacy tab slugs canonicalize per add-agent-builder-hub
              D5 (surfaces.ts SURFACE_SLUG_ALIASES). */}
          {/* Retired sections (add-supply-studio-migration 4.5): presets →
              Settings 原生面; packs → the agent-market face (install panel).
              MUST NOT 404 (e2e 回归钉). */}
          <Route
            path="/settings/presets"
            element={<Navigate to={settingsPath("general")} replace state={location.state} />}
          />
          <Route
            path="/settings/packs"
            element={<Navigate to="/agents" replace state={location.state} />}
          />
          {/* Retired section (settings-connect-center): the search wiring moved
              into the connections section's search-service card. The slug stays
              addressable via this stable redirect, per settings-surface. */}
          <Route
            path="/settings/websearch"
            element={<Navigate to="/settings/connections?panel=search" replace state={location.state} />}
          />
          {/* restructure-yizuo-ia: `channels` left the Settings container for
              primary navigation — the old address must not open the modal. */}
          <Route path="/settings/channels" element={<Navigate to="/channels" replace />} />
          {/* unify-material-market: tools/skills/plugins are market tabs now. */}
          <Route path="/settings/mcp" element={<Navigate to="/agents?tab=tools" replace />} />
          <Route path="/settings/skills" element={<Navigate to="/agents?tab=skills" replace />} />
          <Route path="/settings/plugins" element={<Navigate to="/agents?tab=plugins" replace />} />
          <Route
            path="/settings/:section"
            element={<SettingsDialog backgroundPath={backgroundPath} />}
          />
        </Routes>
      )}
    </div>
  );
}
