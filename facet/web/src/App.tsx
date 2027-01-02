// Facet's thin shell: a header (text site mark + identity + locale switcher +
// login/logout) over hash-addressed views — the mechanism-first intro
// (#/, the default landing), the 壹座 packs market surface reused verbatim
// (#/packs), the MCP catalog (#/mcp), and the docs view (#/docs). v1 scope on
// the facet domain: browse, inspect, subscribe (recorded at the market),
// publish via the same /api/packs API. Cell-side install stays a 壹座 surface
// — the service answers /api/mypacks/* with a guided 501 and the dialog shows it.
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ToastV2Host } from "@platform/core/shared/components/ui/toast";
import { Button } from "@platform/core/shared/components/ui/button";
import { Icon } from "@platform/core/shared/components/ui/icon";
import { useLanguage } from "@platform/core/shared/i18n/useLanguage";
import { FACET_HELP_COMMAND } from "./cliFacts";
import { Container } from "./Container";
import { ErrorBoundary } from "./ErrorBoundary";
import { NavMenu } from "./NavMenu";
import { activeNavId, consoleNav, HOME_HASH, INTRO_HASH, primaryNav } from "./nav-model";
import { WORKBENCH_HEADER_STORAGE_KEY } from "./pack-workbench-model";
import type { FleetView as HumanFleetView } from "./HumanBoardView";
// `boards` is the pack-board hub; the other four are the human board's faces.
// Declared here (not in HumanBoardView.tsx) so the hub stays in this change's
// own files and the human board keeps its existing contract untouched.
type FleetView = HumanFleetView | "boards";
import { packsViewOf, MYPACKS_VIEW_HASH, PACKS_MARKET_VIEW_HASH, LEGACY_MYPACKS_VIEW_HASH, type PacksView } from "./my-packs-model";
import { useAuthStore } from "@platform/core/shared/hooks/useAuth";
import type { SettingsPane } from "./SettingsView";
import { slugFromPath } from "./team-console-path";
import { FilingFooter, PageFooter } from "./PageFooter";
import { SiteMark } from "./SiteMark";
import { CopilotHost } from "./CopilotHost";

// ── Route views load lazily (surface budget: facetHost) ─────────────────────
// The shell used to statically import every view, so the entry chunk carried
// the whole product (~765KB gzip: workbench, chat, infra, studio, fleets,
// docs…) before anything painted — over the 760KB facetHost budget. Each
// view below is its own chunk, fetched only when its route is visited; the
// entry keeps the shell only (header, nav, i18n boot, auth probe). The single
// <Suspense> boundary sits right under ErrorBoundary (see the render below),
// so a slow chunk shows one loading line instead of a blank page.
const PackMarketView = lazy(() =>
  import("@platform/core/shared/components/packs/PackMarketView").then((m) => ({ default: m.PackMarketView })),
);
const CurateView = lazy(() => import("./CurateView").then((m) => ({ default: m.CurateView })));
const DocsView = lazy(() => import("./DocsView").then((m) => ({ default: m.DocsView })));
const DomainsView = lazy(() => import("./DomainsView").then((m) => ({ default: m.DomainsView })));
const DomainDetailView = lazy(() =>
  import("./DomainDetailView").then((m) => ({ default: m.DomainDetailView })),
);
const AbilityCatalogView = lazy(() =>
  import("@platform/core/shared/components/domain/AbilityCatalogView").then((m) => ({ default: m.AbilityCatalogView })),
);
const AbilityPortfolioBoard = lazy(() =>
  import("@platform/core/shared/components/domain/AbilityPortfolioBoard").then((m) => ({
    default: m.AbilityPortfolioBoard,
  })),
);
const AbilityDetailView = lazy(() =>
  import("@platform/core/shared/components/domain/AbilityDetailView").then((m) => ({ default: m.AbilityDetailView })),
);
// 全局检索面板：条件挂载（只在 Ctrl/⌘K 打开时加载），no-open 时不下载它的 chunk。
const GlobalFindPalette = lazy(() =>
  import("@platform/core/shared/components/search/GlobalFindPalette").then((m) => ({ default: m.GlobalFindPalette })),
);
const ObjectDocsView = lazy(() => import("./ObjectDocsView").then((m) => ({ default: m.ObjectDocsView })));
const ObjectDocDetailView = lazy(() => import("./ObjectDocsView").then((m) => ({ default: m.ObjectDocDetailView })));
const FleetsView = lazy(() => import("./FleetsView").then((m) => ({ default: m.FleetsView })));
const ExposeView = lazy(() => import("./ExposeView").then((m) => ({ default: m.ExposeView })));
const RbacView = lazy(() => import("./RbacView").then((m) => ({ default: m.RbacView })));
// 凭据（credential ability）：清单 + owner 审批后的明文读取（us-credentials-web-face）。
const CredentialsView = lazy(() => import("./CredentialsView").then((m) => ({ default: m.CredentialsView })));
const WorkbenchView = lazy(() => import("./WorkbenchView").then((m) => ({ default: m.WorkbenchView })));
const WorkbenchSpecView = lazy(() => import("./WorkbenchSpecView").then((m) => ({ default: m.WorkbenchSpecView })));
const BoardWorkbenchView = lazy(() =>
  import("./BoardWorkbenchView").then((m) => ({ default: m.BoardWorkbenchView })),
);
const InfraView = lazy(() => import("./InfraView").then((m) => ({ default: m.InfraView })));
// 交流中心（add-facet-comm-center 1.2）：账本人面复用 platform 同一页（@ 指进 web/src），
// facet 不复制页面；只把 refs 链接从平台路径 /tide?... 改写成 hash 路由 #/tide?...。
const CommCenterPage = lazy(() =>
  import("@platform/core/shared/pages/CommCenterPage").then((m) => ({ default: m.CommCenterPage })),
);
const PackWorkbenchView = lazy(() => import("./PackWorkbenchView").then((m) => ({ default: m.PackWorkbenchView })));
const HomeView = lazy(() => import("./HomeView").then((m) => ({ default: m.HomeView })));
const HumanBoardView = lazy(() => import("./HumanBoardView").then((m) => ({ default: m.HumanBoardView })));
const EntryView = lazy(() => import("./EntryView").then((m) => ({ default: m.EntryView })));
const CatalogView = lazy(() => import("./CatalogView").then((m) => ({ default: m.CatalogView })));
const PackDetailPage = lazy(() =>
  import("@platform/core/shared/components/packs/PackDetailPage").then((m) => ({ default: m.PackDetailPage })),
);
const MineView = lazy(() => import("./MineView").then((m) => ({ default: m.MineView })));
const MyPacksPanel = lazy(() => import("./MyPacksPanel").then((m) => ({ default: m.MyPacksPanel })));
const StudioView = lazy(() => import("./StudioView").then((m) => ({ default: m.StudioView })));
const SettingsView = lazy(() => import("./SettingsView").then((m) => ({ default: m.SettingsView })));
const TeamConsoleView = lazy(() => import("./TeamConsoleView").then((m) => ({ default: m.TeamConsoleView })));
const LegalView = lazy(() => import("./LegalView").then((m) => ({ default: m.LegalView })));
// The in-page conversation window (facet-market-conversation-surface 2.2):
// the pack detail's chat step opens HERE, not on platform.finddatatech.cloud.
// 条件挂载：只有窗口打开时才加载会话 chunk（关闭态本来返回 null）。
const ConversationWindow = lazy(() =>
  import("./ConversationTranscript").then((m) => ({ default: m.ConversationWindow })),
);
// The #/chat entry (conversation-multi-agent-ux 2.4): mounts 壹座's ChatPage.
const ChatEntryView = lazy(() => import("./ChatEntryView").then((m) => ({ default: m.ChatEntryView })));

// Conditional views (add-facet-content-management): #/mine needs a signed-in
// viewer, #/curate needs an admin — an unauthorized deep link falls back to
// the intro landing (the data plane rejects those calls anyway).
// studio (add-supply-studio-migration 1.6): the supply-domain creation face —
// signed-in only (documents are owner-scoped; anonymous deep links fall back
// to the intro landing, same gate as #/mine).
// settings (facet-settings-surface): the configuration surface. NOT gated at
// the view level — anonymous viewers get login guidance per pane, so the
// provider pane (browser-local) stays viewable and #/settings never bounces
// to the intro landing.
type View = "intro" | "home" | "chat" | "infra" | "expose" | "packs" | "packDetail" | "catalog" | "docs" | "domains" | "domainDetail" | "objects" | "objectDetail" | "abilities" | "abilitiesBoard" | "abilityDetail" | "mine" | "curate" | "studio" | "fleets" | "tide" | "dashboards" | "dashboardBoard" | "workbench" | "workbenchSpec" | "settings" | "rbac" | "credentials" | "comm" | "legalTerms" | "legalPrivacy";

/** Identity probe result, in THREE states, and the difference matters:
 *    undefined — the probe has not answered yet (paint nothing identity-gated)
 *    null      — answered, nobody is signed in
 *    object    — answered, signed in
 *  A two-state `null | user` cannot tell "still loading" from "anonymous", so
 *  the shell used to flash a signed-in affordance for everyone and then remove
 *  it. `loginEnabled` rides along because the header decides whether to offer a
 *  login entry before it knows who you are (a deployment without Logto would
 *  otherwise link to a /auth/login that 404s). */
type WhoamiUser = { email: string; groups: string[]; creator?: boolean; admin?: boolean; loginEnabled?: boolean } | null | undefined;

const VIEW_HASH: Record<View, string> = {
  // 介绍页现在有独立地址（#/intro）：`#/` 仍是它，但登录后一律落到工作台首页，
  // 所以壳层内部（账号菜单、页脚）指向介绍页时要写明地址，不能再用 `#/`。
  intro: INTRO_HASH,
  // 工作台首页（IA 收紧后的登录落点）：与介绍页分址——`#/` 永远是可分享的
  // 介绍页，工作台是登录后的工作面，一条 hash 不承担两种语义。
  home: HOME_HASH,
  // conversation-multi-agent-ux 2.4: the conversation entry mounts 壹座's own
  // ChatPage (through the `@` alias) — facet has no local copy.
  chat: "#/chat",
  packs: "#/packs",
  // 详情页是 `<id>` 的地址，没有单一 hash；`go("packDetail")` 不该被调用
  // （两个入口都直接写 `#/packs/<id>`）。放进表里只为满足 Record 的完备性。
  packDetail: "#/packs",
  catalog: "#/catalog",
  docs: "#/docs",
  domains: "#/domains",
  // 领域详情是 `<id>` 地址，同 packDetail：go("domainDetail") 不该被调用。
  domainDetail: "#/domains",
  objects: "#/objects",
  // 对象详情是 `<id>` 地址，同 domainDetail：go("objectDetail") 不该被调用。
  objectDetail: "#/objects",
  abilities: "#/abilities",
  abilitiesBoard: "#/abilities/board",
  // 能力解释页是 `<id>` 地址，同 packDetail：go("abilityDetail") 不该被调用。
  abilityDetail: "#/abilities",
  mine: "#/mine",
  curate: "#/curate",
  studio: "#/studio",
  fleets: "#/fleets",
  tide: "#/tide",
  dashboards: "#/dashboards",
  // 单块看板的现场渲染是 `<key>` 地址，同 packDetail：go("dashboardBoard") 不该被调用。
  dashboardBoard: "#/dashboards",
  workbench: "#/workbench",
  // workbench spec 视图是 `<specId>` 地址，同上。
  workbenchSpec: "#/workbench",
  settings: "#/settings",
  // 权限与决策（agent-rbac 可见面）：只读策略与裁决记录的中枢一页。
  rbac: "#/rbac",
  // 凭据（credential ability）：元数据清单 + 明文要本机 owner 确认+用途。
  credentials: "#/credentials",
  // 平台基础层观测台（facet-infra-observability）：六层共用一份快照。
  infra: "#/infra",
  // 对外入口（cross-machine-expose 的控制台可见面）：机器 / 服务 / grant / 审计。
  expose: "#/expose",
  legalTerms: "#/legal/terms",
  legalPrivacy: "#/legal/privacy",
  // 交流中心（add-facet-comm-center）：agent_messages 唯一账本的人面。
  comm: "#/comm",
};

/** Hash → view, gated by identity; unknown/empty/unauthorized fall back to intro.
 *
 *  The query rides the hash (`#/studio?doc=bp_x` — supply-studio 深链契约, the
 *  shape the cross-domain back-links use), so the view match reads the PATH
 *  part only. Comparing the whole hash dropped every deep link to intro: the
 *  fleet 来源蓝图 chip opened the market page instead of the document (live
 *  2026-11-08). */
/** 详情页的 pack id：`#/packs/<id>` → `<id>`；不是详情地址则 null。 */
function hashPackId(hash: string): string | null {
  const path = hash.split("?")[0];
  const prefix = "#/packs/";
  if (!path.startsWith(prefix)) return null;
  const id = path.slice(prefix.length);
  return id ? decodeURIComponent(id) : null;
}

/** 能力解释页的 id：`#/abilities/<id>` → `<id>`；`#/abilities/board` 与列表地址都返回 null。 */
function hashAbilityId(hash: string): string | null {
  const path = hash.split("?")[0];
  const prefix = "#/abilities/";
  if (!path.startsWith(prefix) || path === "#/abilities/board") return null;
  const id = path.slice(prefix.length);
  return id ? decodeURIComponent(id) : null;
}

/** 目录页的物种预选：`#/catalog?species=mcp` 或旧地址 `#/mcp`。 */
/** 领域详情的 id：`#/domains/<id>` 或 `#/solutions/<id>` → `<id>`；不是详情地址则 null。 */
function hashDomainId(hash: string): string | null {
  const path = hash.split("?")[0];
  for (const prefix of ["#/domains/", "#/solutions/"]) {
    if (path.startsWith(prefix)) {
      const id = path.slice(prefix.length);
      return id ? decodeURIComponent(id) : null;
    }
  }
  return null;
}

/** 方案对象详情的 id：`#/objects/<id>` → `<id>`；不是详情地址则 null。 */
function hashObjectId(hash: string): string | null {
  const path = hash.split("?")[0];
  const prefix = "#/objects/";
  if (!path.startsWith(prefix)) return null;
  const id = path.slice(prefix.length);
  return id ? decodeURIComponent(id) : null;
}

function hashSpecies(hash: string): string {
  const path = hash.split("?")[0];
  if (path === "#/mcp") return "mcp";
  const q = hash.split("?")[1];
  if (!q) return "all";
  return new URLSearchParams(q).get("species") ?? "all";
}

/** 设置面的子页：`#/settings/<pane>`；未知/缺省落到设备配对（canonical 第一页）。 */
function hashSettingsPane(hash: string): SettingsPane {
  const path = hash.split("?")[0];
  const pane = path.startsWith("#/settings/") ? path.slice("#/settings/".length) : "";
  return pane === "provider" || pane === "prefs" ? pane : "pairing";
}

/**
 * 舰队页的人看板三视图：`#/fleets` 缺省 attention，
 * `#/fleets?view=stories|activity|config` 深链到另外几屏（add-human-tide-board
 * 2.1）；`view=boards` 是 pack 看板总览（tide-board-multi-pack-hub）。
 * 未知值回落到 attention——深链写错不该把首屏渲染成空白。
 */
function hashFleetView(hash: string): FleetView {
  const [path, q] = hash.split("?");
  if ((path !== "#/fleets" && path !== "#/tide") || !q) return "attention";
  const v = new URLSearchParams(q).get("view");
  return v === "agents" || v === "lanes" || v === "stories" || v === "activity" || v === "config" || v === "boards" || v === "evidence" || v === "mappings" ? v : "attention";
}

// `boards` widens the human-board sub-view union owned by HumanBoardView;
// FleetsView's prop must accept the same deep link App.tsx derives.
export type { FleetView };

/** 旧可见面入口 → 新 IA 的兼容跳转（facet-surface-ia-rework）。
 *  素材目录/旧 MCP 归能力；方案对象/旧创作台/我的团队归方案或 Tide 构建；旧 hash 不 404。 */
export function canonicalHash(hash: string): string {
  const [path, query] = hash.split("?");
  let next = path;
  if (path === "#/catalog" || path === "#/mcp") next = "#/abilities";
  else if (path === "#/objects" || path.startsWith("#/objects/")) next = "#/packs";
  else if (path === "#/studio") next = "#/tide";
  else if (path === "#/fleets") next = "#/tide";
  if (next === path) return hash;
  return `${next}${query ? `?${query}` : ""}`;
}

function viewFromHash(hash: string, user: WhoamiUser): View {
  hash = canonicalHash(hash);
  const path = hash.split("?")[0];
  // 工作台首页（IA 收紧）：登录后可读；匿名深链退回介绍页（四份读面本身也 401）。
  if (path === "#/home") return user ? "home" : "intro";
  // 介绍页的独立地址：登录后想看产品介绍不再依赖「停在 `#/`」这条隐式路径。
  if (path === INTRO_HASH) return "intro";
  // 详情页（pack-detail-as-page 1.1）：必须**先于** `#/packs` 匹配，
  // 否则 `#/packs/<id>` 会落到列表。
  if (path.startsWith("#/packs/") && path.length > "#/packs/".length) return "packDetail";
  if (path === "#/packs" || path === LEGACY_MYPACKS_VIEW_HASH) return "packs";
  // 法务页：页脚两份文本都落在同一壳层里，不能回落成入口页。
  if (path === "#/legal/terms") return "legalTerms";
  if (path === "#/legal/privacy") return "legalPrivacy";
  // 对话入口（conversation-multi-agent-ux 2.4）：登录门在页内给同口径失败态
  // （ChatEntryView 复用壹座的 loading/auth-error/login 三态），不在视图级退回 intro。
  if (path === "#/chat") return "chat";
  // #/mcp 退役（unify-material-catalog-page 2.2）：旧地址不断，落到目录页的 MCP 页签。
  if (path === "#/mcp") return "catalog";
  if (path === "#/catalog") return "catalog";
  if ((path.startsWith("#/domains/") || path.startsWith("#/solutions/")) && path.length > ("#/domains/").length) return "domainDetail";
  if (path === "#/domains") return "domains";
  if (path.startsWith("#/objects/") && path.length > "#/objects/".length) return "objectDetail";
  if (path === "#/objects") return "objects";
  if (path === "#/abilities/board") return "abilitiesBoard";
  if (path === "#/abilities") return "abilities";
  if (path.startsWith("#/abilities/") && path.length > "#/abilities/".length) return "abilityDetail";
  if (path === "#/docs") return "docs";
  // 设置面匿名可达（facet-settings-surface D5）：身份门在页内按 pane 给登录引导，
  // 不在视图级退回 intro——否则匿名访客连「未配置」的诚实状态都看不到。
  if (path === "#/settings" || path.startsWith("#/settings/")) return "settings";
  if (path === "#/mine") return user ? "mine" : "intro";
  if (path === "#/studio") return user ? "studio" : "intro";
  if (path === "#/fleets") return user ? "fleets" : "intro";
  if (path === "#/tide") return user ? "tide" : "intro";
  if (path === "#/dashboards") return user ? "dashboards" : "intro";
  // 单块看板的现场渲染（workbench-spec/1）：卡片不再只能跳出到原页面。
  if (path.startsWith("#/dashboards/") && path.length > "#/dashboards/".length) return user ? "dashboardBoard" : "intro";
  if (path.startsWith("#/workbench/") && path.length > "#/workbench/".length) return "workbenchSpec";
  if (path === "#/workbench") return user ? "workbench" : "intro";
  // 权限与决策（agent-rbac）：签入即可读自己的裁决面；匿名深链退回 intro。
  if (path === "#/rbac") return user ? "rbac" : "intro";
  // 凭据：签入即可读清单；明文由后端按本机 owner 再判一次，匿名深链退回 intro。
  if (path === "#/credentials") return user ? "credentials" : "intro";
  // 平台基础层（facet-infra-observability）：签入后可读六层快照；匿名深链退回 intro。
  if (path === "#/infra") return user ? "infra" : "intro";
  // 对外入口（cross-machine-expose）：签入后可管理机器/服务/grant；匿名深链退回 intro。
  if (path === "#/expose") return user ? "expose" : "intro";
  // 交流中心：签入即可读账本投影；匿名深链退回 intro（API 本身也 401）。
  if (path === "#/comm") return user ? "comm" : "intro";
  if (path === "#/curate") return user?.admin ? "curate" : "intro";
  return "intro";
}

function Whoami({ onUser }: { onUser: (u: WhoamiUser, loginEnabled: boolean) => void }) {
  // 回调走 ref，effect 空依赖：宿主传的是内联箭头（每次渲染新引用），把它放进
  // 依赖数组会让「请求 → setState → 重渲染 → 新箭头 → 再请求」无限自激
  // （2026-11-22 实测：打开详情页后 /api/whoami 被连打上百次）。身份只探一次。
  const onUserRef = useRef(onUser);
  onUserRef.current = onUser;
  useEffect(() => {
    fetch("/api/whoami")
      .then((r) => r.json())
      .then((d) => onUserRef.current(d?.email ? d : null, d?.loginEnabled === true))
      // A failed probe means "we do not know who you are" — the anonymous face
      // is the honest answer, and the login entry stays hidden (we also do not
      // know whether this deployment can log anyone in).
      .catch(() => onUserRef.current(null, false));
  }, []);
  return null;
}

/** Five-locale switcher; an explicit choice persists in the app's locale store. */
function LocaleSwitcher() {
  const { t } = useTranslation();
  const { locale, locales, changeLocale } = useLanguage();
  return (
    <select
      aria-label={t("facetShell.langLabel")}
      data-testid="facet-locale-switcher"
      value={locale}
      onChange={(e) => changeLocale(e.target.value as (typeof locales)[number]["code"])}
      className="min-h-7 rounded-md border border-border bg-background px-2 py-1 text-xs text-muted-foreground"
    >
      {locales.map((l) => (
        <option key={l.code} value={l.code}>
          {l.label}
        </option>
      ))}
    </select>
  );
}

/** The account control: identity + the author/admin entries that no longer
 *  deserve a primary tab (overhaul-facet-shell-ia-and-space). Dependency-free
 *  menu — outside click and Escape close it, `aria-expanded`/`aria-haspopup`
 *  announce it, and the email lives here instead of widening the header row.
 *  Critically, the control states WHO is signed in even when closed: the
 *  earlier silent-login failure (a viewer believed to be signed in, header
 *  still anonymous) must stay impossible. */

/** The panel is `w-56`; the constant exists so the anchor maths below cannot
 *  drift away from the class. */
const ACCOUNT_MENU_WIDTH = 224;

/** Where the panel's left edge goes, in viewport coordinates.
 *
 *  A fixed `right-0` anchor clipped the panel's own first characters off the
 *  screen whenever the header wrapped the chip toward the middle of a narrow
 *  viewport (measured at 390px: chip 124..207 ⇒ panel left = −17px; 「已登录」、
 *  「我的发布」、「内容运营」、「退出登录」 each lost their first glyph, and
 *  `scrollWidth` stayed 0 because the document does not scroll — the text was
 *  simply outside). Pick from the room actually available: right-align to the
 *  chip, else left-align to it, else clamp inside the viewport with a gutter.
 *  Pure and total so the three branches are testable without a browser. */
function accountMenuLeft(chip: { left: number; right: number }, viewportWidth: number): number {
  const gutter = 8;
  const rightAligned = chip.right - ACCOUNT_MENU_WIDTH;
  if (rightAligned >= gutter) return rightAligned;
  if (chip.left + ACCOUNT_MENU_WIDTH <= viewportWidth - gutter) return chip.left;
  return Math.max(gutter, viewportWidth - ACCOUNT_MENU_WIDTH - gutter);
}

/** Account-menu entries are view ids plus the mypacks deep link, which lives
 *  inside #/packs (not a top-level route). */
type AccountItemId = View | "mypacks";

/** 云端 remote provider 的响应形状（GET /api/cloud-provider）。
 *  壳层只消费这份声明，不再自带一份硬编码的云端页清单。 */
interface CloudRemoteView {
  id?: string;
  view?: string;
  title?: string;
  description?: string;
  href?: string;
  readOnly?: boolean;
}
interface CloudProviderInfo {
  id?: string;
  name?: string;
  englishName?: string;
  status?: string;
  endpoint?: string;
  readOnly?: boolean;
  error?: string | null;
  views?: CloudRemoteView[];
}

type CloudStatusKey = "connected" | "configured" | "unreachable" | "disabled" | "unknown" | "loading";

const CLOUD_VIEW_IDS = new Set<View>(["intro", "packs", "catalog", "domains", "objects", "docs"]);
const CLOUD_STATUS_DOT: Record<CloudStatusKey, string> = {
  connected: "bg-emerald-500",
  configured: "bg-amber-500",
  unreachable: "bg-red-500",
  disabled: "bg-muted-foreground/40",
  unknown: "bg-muted-foreground/50",
  loading: "bg-muted-foreground/50",
};

function cloudStatusKeyOf(provider: CloudProviderInfo | null, loading: boolean): CloudStatusKey {
  if (loading) return "loading";
  const status = provider?.status;
  if (status === "connected" || status === "configured" || status === "unreachable" || status === "disabled") return status;
  return "unknown";
}

function cloudViewIdsOf(provider: CloudProviderInfo | null): View[] {
  const out: View[] = [];
  const seen = new Set<View>();
  for (const row of provider?.views ?? []) {
    const raw = typeof row?.view === "string" ? row.view : typeof row?.id === "string" ? row.id : "";
    const id = raw.trim() as View;
    if (!CLOUD_VIEW_IDS.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function CloudMenu({
  items,
  activeId,
  label,
  hint,
  status,
  statusLabel,
  providerName,
  disabled,
  onSelect,
}: {
  items: { id: View; label: string }[];
  activeId: View | null;
  label: string;
  hint: string;
  status: CloudStatusKey;
  statusLabel: string;
  providerName?: string;
  disabled?: boolean;
  onSelect: (id: View) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const activeLabel = items.find((it) => it.id === activeId)?.label;
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        data-testid="facet-cloud-menu-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={`${label} · ${statusLabel}`}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className={`flex min-h-7 items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm transition-colors disabled:cursor-default disabled:opacity-75 ${
          activeId
            ? "border-primary/35 bg-primary/[0.06] text-primary"
            : "border-border text-muted-foreground hover:text-foreground"
        }`}
      >
        <svg aria-hidden viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.3">
          <path d="M4.5 12.5h7a2.5 2.5 0 0 0 .3-5A3.8 3.8 0 0 0 4.6 6.4a3 3 0 0 0-.1 6.1Z" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="hidden md:inline">{activeLabel ?? label}</span>
        <span className="inline-flex items-center gap-1 text-[11px] font-normal opacity-80" data-testid="facet-cloud-status">
          <span className={`inline-block h-1.5 w-1.5 rounded-full ${CLOUD_STATUS_DOT[status]}`} aria-hidden />
          <span className="hidden md:inline">{statusLabel}</span>
        </span>
        <svg
          aria-hidden
          viewBox="0 0 12 12"
          className={`h-3 w-3 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="M2.5 4.5 6 8l3.5-3.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          role="menu"
          data-testid="facet-cloud-menu"
          className="absolute left-0 z-30 mt-1 w-64 max-w-[calc(100vw-1rem)] rounded-md border border-border bg-background p-1 shadow-lg md:left-auto md:right-0"
        >
          <div className="px-2 py-1.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${CLOUD_STATUS_DOT[status]}`} aria-hidden />
              <span>{providerName ?? label}</span>
              <span className="text-muted-foreground">· {statusLabel}</span>
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{hint}</p>
          </div>
          <div className="my-1 border-t border-border" />
          {items.map((item) => {
            const active = item.id === activeId;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-testid={`facet-cloud-${item.id}`}
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  setOpen(false);
                  onSelect(item.id);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted ${
                  active ? "bg-primary/[0.06] font-medium text-primary" : ""
                }`}
              >
                <span>{item.label}</span>
                {active && (
                  <svg aria-hidden viewBox="0 0 12 12" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M2.5 6.5 5 9l4.5-5.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** 「我的功能集」里的云端来源卡：把智能体市场/素材目录明确投影为云端
 *  只读供给，让人知道哪些是本地已装、哪些只是云端可浏览。 */
function CloudSourceCard({
  views,
  providerName,
  status,
  statusLabel,
  title,
  hint,
  marketLabel,
  onOpen,
}: {
  views: { id: View; label: string }[];
  providerName: string;
  status: CloudStatusKey;
  statusLabel: string;
  title: string;
  hint: string;
  marketLabel: string;
  onOpen: (id: View) => void;
}) {
  const links = views.filter((v) => v.id === "packs" || v.id === "catalog");
  if (links.length === 0) return null;
  return (
    <section
      data-testid="facet-cloud-source"
      className="space-y-2 rounded-lg border border-sky-500/25 bg-sky-500/[0.02] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium text-foreground">{title}</h2>
        <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className={`inline-block h-1.5 w-1.5 rounded-full ${CLOUD_STATUS_DOT[status]}`} aria-hidden />
          {providerName} · {statusLabel}
        </span>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>
      <div className="flex flex-wrap gap-2">
        {links.map((v) => (
          <button
            key={v.id}
            type="button"
            data-testid={`facet-cloud-source-${v.id}`}
            onClick={() => onOpen(v.id)}
            className="inline-flex min-h-7 items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium hover:border-primary/50 hover:text-primary"
          >
            {v.id === "packs" ? marketLabel : v.label}
          </button>
        ))}
      </div>
    </section>
  );
}

function AccountMenu({
  email,
  label,
  loggedInAs,
  items,
  onSelect,
  logoutLabel,
}: {
  email: string;
  label: string;
  loggedInAs: string;
  items: [AccountItemId, string][];
  onSelect: (v: AccountItemId) => void;
  logoutLabel: string;
}) {
  const [open, setOpen] = useState(false);
  /** Distance from the wrapper's left edge to the panel's left edge; null until
   *  the first open (the panel renders only when open, so it is always set). */
  const [panelLeft, setPanelLeft] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        ref={chipRef}
        data-testid="facet-user-chip"
        title={loggedInAs}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            setOpen(false);
            return;
          }
          const chip = chipRef.current?.getBoundingClientRect();
          const wrapper = ref.current?.getBoundingClientRect();
          if (chip && wrapper) {
            setPanelLeft(
              accountMenuLeft(chip, document.documentElement.clientWidth) - wrapper.left,
            );
          }
          setOpen(true);
        }}
        className="flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <span className="inline-block h-2 w-2 rounded-full bg-success" aria-hidden />
        <span>{label}</span>
        <svg
          aria-hidden
          viewBox="0 0 12 12"
          className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="M2.5 4.5 6 8l3.5-3.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          role="menu"
          data-testid="facet-account-menu"
          style={{ left: panelLeft ?? 0 }}
          className="absolute z-20 mt-1 w-56 rounded-md border border-border bg-background p-1 shadow-sm"
        >
          <p className="truncate px-2 py-1.5 text-xs text-muted-foreground" title={email}>
            {loggedInAs}
          </p>
          <div className="my-1 border-t border-border" />
          {items.map(([id, itemLabel]) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              data-testid={`facet-account-${id}`}
              onClick={() => {
                setOpen(false);
                onSelect(id);
              }}
              className="block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted"
            >
              {itemLabel}
            </button>
          ))}
          <div className="my-1 border-t border-border" />
          <button
            type="button"
            role="menuitem"
            data-testid="facet-account-logout"
            onClick={() => (window.location.href = "/api/auth/logout")}
            className="block w-full rounded px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {logoutLabel}
          </button>
        </div>
      )}
    </div>
  );
}

/** Where 壹座 lives: the secondary "去壹座做更多" link, and the pack wizard's
 *  handoff path shape (`/chat?preset=…`). The conversation itself no longer
 *  jumps there (facet-market-conversation-surface 2.2). */
const FACET_PLATFORM_ORIGIN = "https://platform.finddatatech.cloud";

/** C2 local gateway override; absent = the C3 hosted endpoint on this origin
 *  (the same express app mounts /api/session, facet/session-routes.js). */
const FACET_CONVERSATION_GATEWAY = import.meta.env.VITE_FACET_CONVERSATION_GATEWAY ?? null;

function readHeaderCollapsed(): boolean {
  try {
    return window.localStorage.getItem(WORKBENCH_HEADER_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function App() {
  const { t, i18n } = useTranslation();
  // undefined = probe has not answered yet (see WhoamiUser). Never `null`: that
  // would claim "anonymous" during loading and paint affordances that then flip.
  const [user, setUser] = useState<WhoamiUser>(undefined);
  // Whether this deployment can start a login at all (whoami reports it). Kept
  // separate from `user` because the header needs it while anonymous — it is
  // the difference between "sign in" and a link to a 404.
  const [loginEnabled, setLoginEnabled] = useState(false);
  // 云端 remote provider：入口 / 状态 / 只读视图都来自后端声明，不在壳层硬编码。
  const [cloud, setCloud] = useState<{ loading: boolean; provider: CloudProviderInfo | null }>({
    loading: true,
    provider: null,
  });
  // `viewFromHash` takes the SETTLED identity; during the probe it must not
  // grant gated views, so it reads `null` until the answer is in.
  const [view, setView] = useState<View>(() => viewFromHash(window.location.hash, null));
  // 「我的功能集」是 #/packs 的子视图（add-facet-pack-dashboard-ia 1.2）：
  // 与 fleetView 同纪律——hash 决定子态，刷新/深链同一处派生，未知值回落 market。
  const [packsView, setPacksView] = useState<PacksView>(() => packsViewOf(window.location.hash));
  // The fleet a cast lands (facet-fleet-from-cast): passed from StudioView so
  // the fleets view opens ON the newly-landed team, not the first in the list.
  const [pendingFleetId, setPendingFleetId] = useState<string | null>(null);
  // 目录页的物种预选来自 hash 的 query（`#/catalog?species=mcp`；旧 `#/mcp`
  // 也靠这条走 MCP 页签）。跟着 hashchange 一起更新，否则从导航切进来会丢预选。
  const [catalogSpecies, setCatalogSpecies] = useState<string>(() => hashSpecies(window.location.hash));
  // 详情页的 pack id 来自 hash 路径（`#/packs/<id>`），与视图一起更新。
  const [packDetailId, setPackDetailId] = useState<string | null>(() => hashPackId(window.location.hash));
  const [domainDetailId, setDomainDetailId] = useState<string | null>(() => hashDomainId(window.location.hash));
  const [abilityDetailId, setAbilityDetailId] = useState<string | null>(() => hashAbilityId(window.location.hash));
  const [objectDetailId, setObjectDetailId] = useState<string | null>(() => hashObjectId(window.location.hash));
  // 设置面当前子页（`#/settings/<pane>`）；跟着 hashchange 走，深链与页内切换同一条路。
  const [settingsPane, setSettingsPane] = useState<SettingsPane>(() => hashSettingsPane(window.location.hash));
  // 舰队页的人看板三视图（`#/fleets?view=…`）：与 view 一起从 hash 派生，刷新
  // 后停在同一屏；tab 点击只写 hash，由 hashchange 这一处统一改 state。
  const [fleetView, setFleetView] = useState<FleetView>(() => hashFleetView(window.location.hash));
  // Workbench interaction state lives in the shell because folding the header
  // and Focus canvas change the shell's own chrome: the header collapses to a
  // slim one-line strip (persisted locally), and Focus canvas hides it
  // entirely while the workbench owns the full viewport.
  const [headerCollapsed, setHeaderCollapsed] = useState<boolean>(() => readHeaderCollapsed());
  // 全局检索（⌘K）：一个入口搜能力/功能集/领域/看板/入口。打开状态放在壳层，
  // 因为快捷键要在任何视图里都生效，而面板不属于任何一个视图。
  const [findOpen, setFindOpen] = useState(false);
  const [workbenchImmersive, setWorkbenchImmersive] = useState(false);
  const [workbenchChatContext, setWorkbenchChatContext] = useState<string | null>(null);
  // The pack detail's chat target while the in-page window is open; `null` =
  // closed. The string is the wizard's handoff path (`/chat?preset=…`) and is
  // used ONLY for the secondary 壹座 link, never as a redirect
  // (facet-market-conversation-surface 2.2).
  const [chatTarget, setChatTarget] = useState<string | null>(null);
  // 详情页的「返回来处」（pack-detail-as-page 5.2）：进入详情时把**当时**的 hash
  // 记下来，返回就回那一条——目录的 ?species=&q= 因此完整保留。
  // 不用 history.length 判：ego/SPA 常从 >1 起（实测 2），会把直开深链退到空白页。
  // 也不用「在 hashchange 里读 location.hash」——那时它已是新值；要记的是上一条。
  const returnHashRef = useRef<string | null>(null);
  const lastHashRef = useRef<string>(window.location.hash);
  // The scrolling element (`<main>`); view changes reset it to the top.
  const scrollerRef = useRef<HTMLElement | null>(null);
  // Narrow-viewport primary tabs scroll horizontally as one line; keep the
  // current tab visible when a deep link or account menu changes the view.
  const facetTabsRef = useRef<HTMLElement | null>(null);
  // A failed OIDC return lands on /?auth_error=state|token. Without this the
  // shell silently shows the anonymous face — the user believes the sign-in
  // happened and wonders why the header still says "登录". Surface it once,
  // then scrub the param so a refresh does not re-raise it.
  const [authError, setAuthError] = useState<string | null>(null);
  // #/chat mounts 壹座's ChatPage through ChatEntryView, whose shell gates on the
  // shared platform auth store (`useAuthStore`). 壹座's own App runs refresh() at
  // mount; the facet host never did, so #/chat sat on "Loading…" forever (its
  // initial loading:true was never resolved). Probe facet's own /api/auth/me once.
  useEffect(() => {
    if (useAuthStore.getState().loading) void useAuthStore.getState().refresh();
  }, []);
  // 云端 provider 声明只探一次：GET /api/cloud-provider 与 /api/infra/overview
  // 共用后端同一份 cloud-provider 装配（含连接状态与只读视图清单）。
  useEffect(() => {
    let alive = true;
    fetch("/api/cloud-provider", { credentials: "same-origin" })
      .then((res) => {
        if (!res.ok) throw new Error(`http_${res.status}`);
        return res.json();
      })
      .then((data: { ok?: boolean; provider?: CloudProviderInfo }) => {
        if (!alive) return;
        const provider = data?.ok && data.provider && typeof data.provider === "object" ? data.provider : null;
        setCloud({ loading: false, provider });
      })
      .catch(() => {
        if (!alive) return;
        setCloud({ loading: false, provider: null });
      });
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const kind = params.get("auth_error");
    if (!kind) return;
    params.delete("auth_error");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
    setAuthError(kind);
  }, []);

  // Whoami resolves after first paint: re-derive the view once identity is in,
  // so an authorized deep link to #/mine or #/curate lands after the probe.
  useEffect(() => {
    setView(viewFromHash(window.location.hash, user));
    setFleetView(hashFleetView(window.location.hash));
    setPacksView(packsViewOf(window.location.hash));
  }, [user]);

  // 登录后落点：`#/` 一律落到工作台首页。
  //
  // 旧实现「只抢一次」（sessionStorage 记账），结果是同一个地址在不同会话里
  // 落点不同——首页职责漂移的来源。现在语义固定：`#/` = 登录后的工作面，
  // 介绍页走独立地址 `#/intro`（账号菜单里有显式入口）。
  useEffect(() => {
    if (!user) return;
    const hash = window.location.hash;
    if (hash && hash !== "#/") return;
    window.location.hash = HOME_HASH;
  }, [user]);

  // 旧 hash 入口（#/catalog、#/objects、#/studio、#/fleets）落到新 IA 的对应页面。
  useEffect(() => {
    const canonical = canonicalHash(window.location.hash);
    if (canonical !== window.location.hash) window.location.hash = canonical;
  }, []);

  useEffect(() => {
    const onHash = () => {
      const hash = window.location.hash;
      const canonical = canonicalHash(hash);
      if (canonical !== hash) {
        window.location.hash = canonical;
        return;
      }
      // 刚离开的那一条若不是详情，它就是「来处」。从这里进详情时记下。
      const prev = lastHashRef.current;
      if (viewFromHash(hash, user) === "packDetail" && prev && viewFromHash(prev, user) !== "packDetail") {
        returnHashRef.current = prev;
      }
      lastHashRef.current = hash;
      setView(viewFromHash(hash, user));
      setCatalogSpecies(hashSpecies(window.location.hash));
      setPackDetailId(hashPackId(window.location.hash));
      setDomainDetailId(hashDomainId(window.location.hash));
      setAbilityDetailId(hashAbilityId(window.location.hash));
      setObjectDetailId(hashObjectId(window.location.hash));
      setSettingsPane(hashSettingsPane(window.location.hash));
      setFleetView(hashFleetView(window.location.hash));
      setPacksView(packsViewOf(hash));
      // A hash navigation is a new page in disguise: the conversation window
      // belongs to the pack it was opened from, so navigating closes it.
      setChatTarget(null);
      setWorkbenchChatContext(null);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [user]);

  // Tabs write the hash (deep-linkable, reload-stable); the hashchange listener
  // above is the single place that moves the view. The path part decides "same
  // view" so a tab click does not strip a live deep-link query (#/studio?doc=).
  const go = useCallback((next: View) => {
    if (window.location.hash.split("?")[0] === VIEW_HASH[next]) setView(next);
    else window.location.hash = VIEW_HASH[next];
  }, []);

  // A view change lands at the top of the new view. `<main>` is the scroll
  // container and `key={view}` only remounts the boundary INSIDE it, so the
  // offset used to carry over: switching away from a long docs page dropped
  // the reader mid-page in the market (the "interaction feels off" complaint).
  // Reset on any view change rather than only on tab clicks: back/forward
  // between views also resets, which beats landing at a half-restored offset
  // in content the reader never saw.
  //
  // The previous view is kept in a ref so the first mount is skipped (the
  // browser's own scroll-into-hash handling must not be fought) and so `view`
  // is a real input rather than an unused dependency.
  const lastView = useRef(view);
  useEffect(() => {
    if (lastView.current === view) return;
    lastView.current = view;
    scrollerRef.current?.scrollTo({ top: 0, left: 0 });
    // Leaving the pack detail closes its conversation window: the window is
    // scoped to the pack it was opened from, and a stale panel over another
    // view would be a conversation about something else entirely.
    setChatTarget(null);
    setWorkbenchChatContext(null);
    setWorkbenchImmersive(false);
  }, [view]);

  // The tab, the back/forward history entry and a bookmark must name the view
  // you are actually on. Seven views share one document, so the static <title>
  // claimed the market on every page — and it ignored the locale entirely. The
  // labels are the same task names the entry row and the account menu use, so a
  // view cannot end up with three names.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-center the active tab when the hash or signed-in tab set changes (read from the DOM)
  useEffect(() => {
    const nav = facetTabsRef.current;
    if (!nav || nav.scrollWidth <= nav.clientWidth) return;
    const active = nav.querySelector<HTMLElement>('[aria-current="page"]');
    // Views outside the primary rows (e.g. the Tide board) have no current
    // tab; start the strip at the left instead of inheriting the previous
    // view's scroll offset.
    if (!active) {
      nav.scrollTo({ left: 0, behavior: "smooth" });
      return;
    }
    const left = active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
    nav.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
  }, [view, user]);

  useEffect(() => {
    // 详情页没有自己的入口名（它不是导航项，而是市场里的一张卡打开的面），
    // 沿用市场的名字，否则会拼出不存在的 key 并显示成裸串。
    const ns = view === "mine" || view === "curate" || view === "settings" ? "account" : "entries";
    const label = view === "packs" && packsView === "mine"
      ? t("facetShell.entries.mypacks")
      : view === "packDetail"
      ? t("facetShell.entries.packs")
      // 领域详情与 packDetail 同理：它不是导航项，没有 entries.domainDetail 这个 key。
      // 落回「领域方案」的入口名，随后由 DomainDetailView 用领域标题覆盖。
      // chat 同理用既有 nav.chat（五语皆有），不新增 locale key。
      : view === "domainDetail" ? t("facetShell.entries.domains")
      // 能力解释页归在「能力」这一组，原因同领域详情。
      : view === "abilityDetail" ? t("facetNav.abilities")
      : view === "objectDetail" ? t("facetShell.entries.objects")
      : view === "legalTerms" ? t("legal.terms.title")
      : view === "legalPrivacy" ? t("legal.privacy.title")
      : view === "chat" ? t("nav.chat")
      : view === "home" ? t("facetShell.entries.home")
      // 单块看板 / spec 画布 / 旧工作台都归在「看板」这一组，标题用同一个名字，
      // 否则会拼出不存在的 key 并把裸串（facetShell.entries.dashboardBoard）印进标签页。
      : view === "dashboardBoard" || view === "workbench" || view === "workbenchSpec" ? t("facetNav.dashboards")
      : t(`facetShell.${ns}.${view}`);
    document.title = `${label} · 千面 FACET`;
  }, [view, packsView, t]);

  // Signed-out viewers subscribing from the detail dialog land on the login
  /** A login the viewer asked for, as opposed to one an action forced.
   *
   *  The return path is the signed-in work surface, not "/". Landing an
   *  explicit sign-in back on the intro hands the viewer the page they were
   *  already looking at, which makes the one thing they chose to do feel like
   *  it did nothing (facet-shell-entry-and-narrative).
   *
   *  `safeReturnPath` (server) validates this: a hash fragment rides through
   *  because the value is a same-origin path, and the server reduces absolute
   *  URLs from other hosts to "/". */
  const goLoginToWork = useCallback(() => {
    window.location.href = `/auth/login?rd=${encodeURIComponent("/#/studio")}`;
  }, []);

  // 云端页面不再由壳层硬编码：由 remote provider 的 views 声明投影，状态跟随
// 后端探测结果；禁用 provider 时入口整体消失，使用指南改由全局帮助入口承接。
  const cloudStatus = cloudStatusKeyOf(cloud.provider, cloud.loading);
  const cloudStatusLabel = t(`facetShell.cloudMenu.status.${cloudStatus}`);
  const nonZhLocale = !String(i18n.resolvedLanguage || i18n.language || "").toLowerCase().startsWith("zh");
  const cloudProviderName =
    (nonZhLocale ? cloud.provider?.englishName : cloud.provider?.name) ?? cloud.provider?.name ?? t("facetShell.cloudMenu.label");
  const cloudViews = cloudViewIdsOf(cloud.provider);
  const cloudMenuItems = cloudViews
    .filter((id) => id !== "docs")
    .map((id) => ({ id, label: t(`facetShell.entries.${id}`) }));
  const cloudHasHelp = cloudViews.includes("docs");
  const cloudHidden = cloudStatus === "disabled";
  // 「我的功能集」是 #/packs 的子视图，属于本地工作面：不能把云端菜单标成
  // 正在「智能体市场」，否则用户会以为自己在云端页。
  const cloudMenuActive =
    cloudMenuItems.some((it) => it.id === view) && !(view === "packs" && packsView === "mine") ? view : null;
  // Primary row: local work surfaces only. 对话 is public; the rest appear
  // once signed in (local owner included).
  // 主行与控制台来自 nav-model 的唯一声明（IA 收紧）：主行是每天用的工作面
  // （工作台 / 对话 / 能力 / 看板 / 资源），控制台是装、跑、审、看的地方。
  const tabs = primaryNav(Boolean(user));
  const consoleItems = consoleNav(Boolean(user));
  const activeNav = activeNavId(view);

  // Author-only and admin-only surfaces live behind the account control
  // (overhaul-facet-shell-ia-and-space): they serve a viewer in a few minutes
  // of their month and used to take primary-row width from every visitor. The
  // hashes stay resolvable, so deep links and bookmarks keep working.
  const accountItems: [AccountItemId, string][] = [
    // 我的功能集（add-facet-pack-dashboard-ia 1.2）：已登录访客（local 的
    // owner@local 也算）的入口，深链 #/packs?view=mine，刷新同一子视图。
    ["mypacks", t("facetShell.account.mypacks")],
    ["mine", t("facetShell.account.mine")],
    // 设置面（facet-settings-surface）：账号控件里的常驻入口，深链 #/settings 同样可达。
    ["settings", t("facetShell.account.settings")],
    // 介绍页的显式入口：登录后 `#/` 已固定落到首页，产品介绍必须有一条看得见的路。
    ["intro", t("facetShell.entries.intro")],
    ...((user?.admin ? [["curate", t("facetShell.account.curate")]] : []) as [AccountItemId, string][]),
  ];

  // mypacks 是 #/packs 内的子视图，不是独立路由：直接写 hash，由 hashchange
  // 统一派生 view + packsView（与 fleet 的三视图同纪律）。
  const onAccountSelect = useCallback((id: AccountItemId) => {
    if (id === "mypacks") {
      window.location.hash = MYPACKS_VIEW_HASH;
      return;
    }
    go(id);
  }, [go]);

  const onWorkbenchImmersive = useCallback((on: boolean) => setWorkbenchImmersive(on), []);
  const onAskFacetFromWorkbench = useCallback((context: string) => {
    setChatTarget(null);
    setWorkbenchChatContext(context);
  }, []);
  const toggleHeaderCollapsed = useCallback(() => {
    setHeaderCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(WORKBENCH_HEADER_STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* storage unavailable: keep the in-memory state */
      }
      return next;
    });
  }, []);

  // ⌘K / Ctrl-K 从任何视图打开检索；Esc 由面板自己处理（输入框在焦点里）。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setFindOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const workbenchImmersiveActive = view === "dashboards" && workbenchImmersive;
  const currentViewLabel =
    view === "packs" && packsView === "mine"
      ? t("facetShell.entries.mypacks")
      : view === "packDetail"
        ? t("facetShell.entries.packs")
        : view === "domainDetail"
          ? t("facetShell.entries.domains")
          : view === "abilityDetail"
            ? t("facetNav.abilities")
          : view === "objectDetail"
            ? t("facetShell.entries.objects")
          : view === "legalTerms"
            ? t("legal.terms.title")
            : view === "legalPrivacy"
              ? t("legal.privacy.title")
              : view === "chat"
                ? t("nav.chat")
                : view === "home"
                  ? t("facetShell.entries.home")
                  : view === "dashboardBoard" || view === "workbench" || view === "workbenchSpec"
                    ? t("facetNav.dashboards")
                    : t(`facetShell.entries.${view}`);

  return (
    <div className="flex flex-col h-full min-h-screen bg-background text-foreground">
      <CopilotHost />
      <Whoami onUser={(u, enabled) => { setUser(u); setLoginEnabled(enabled); }} />
      {!workbenchImmersiveActive && (headerCollapsed ? (
        <header
          data-testid="facet-header"
          data-collapsed="1"
          className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5 md:px-6"
        >
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              data-testid="facet-brand"
              onClick={() => go(user ? "home" : "intro")}
              className="flex shrink-0 items-center gap-2 rounded-md text-left"
              title={t(user ? "facetShell.entries.home" : "facetShell.entries.intro")}
            >
              <SiteMark chars="面" size="sm" />
              <span className="text-sm font-semibold">千面 FACET</span>
            </button>
            <span className="text-xs text-muted-foreground" aria-hidden>/</span>
            <span className="truncate text-xs text-muted-foreground" data-testid="facet-header-current">
              {currentViewLabel}
            </span>
          </div>
          <button
            type="button"
            data-testid="facet-header-toggle"
            aria-label={t("facetWorkbench.expandHeader")}
            aria-expanded={false}
            title={t("facetWorkbench.expandHeader")}
            onClick={toggleHeaderCollapsed}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground"
          >
            <svg aria-hidden viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="m4 6 4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </header>
      ) : (
        <header
          data-testid="facet-header"
          data-collapsed="0"
          className="border-b border-border px-3 py-2.5 md:px-6 md:py-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 md:gap-3">
          <button
            type="button"
            data-testid="facet-brand"
            onClick={() => go("intro")}
            className="flex shrink-0 items-center gap-2 rounded-md text-left md:gap-3"
            title={t("facetShell.entries.intro")}
          >
            <SiteMark chars="面" size="md" />
            <span className="text-base font-semibold md:text-lg">千面 FACET</span>
          </button>
          {/* Primary row carries local work surfaces only; cloud-facing pages
              live in the cloud-guide menu on the right. Wrapping is kept for
              narrow viewports and long translated labels. */}
          <nav
            ref={facetTabsRef}
            className="flex w-full min-w-0 flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:ml-2 md:w-auto md:flex-wrap md:gap-2 md:overflow-visible"
            data-testid="facet-tabs"
          >
            {tabs.map((item) =>
              item.children?.length ? (
                <NavMenu
                  key={item.id}
                  label={t(item.labelKey)}
                  testId={item.testId}
                  items={item.children}
                  activeId={activeNav}
                  hint={t("facetNav.groupHint")}
                  onSelect={(next) => go(next.id)}
                />
              ) : (
                <button
                  key={item.id}
                  type="button"
                  data-testid={item.testId}
                  onClick={() => go(item.id)}
                  aria-current={activeNav === item.id ? "page" : undefined}
                  className={`shrink-0 whitespace-nowrap px-2 py-1 text-sm font-medium border-b-2 transition-colors md:px-3 md:py-1.5 ${
                    activeNav === item.id
                      ? "border-primary text-primary"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {t(item.labelKey)}
                </button>
              ),
            )}
          </nav>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2 md:gap-3">
          {cloudHasHelp && (
            <button
              type="button"
              data-testid="facet-help-button"
              aria-label={t("facetShell.entries.docs")}
              title={t("facetShell.entries.docs")}
              onClick={() => go("docs")}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-md border transition-colors ${
                view === "docs"
                  ? "border-primary/35 bg-primary/[0.06] text-primary"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              <svg aria-hidden viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.3">
                <path d="M3 3.5h7.5a2 2 0 0 1 2 2V12H5a2 2 0 0 1-2-2V3.5Z" strokeLinejoin="round" />
                <path d="M5.5 6.5h5M5.5 9h3.5" strokeLinecap="round" />
              </svg>
            </button>
          )}
          {!cloudHidden && (
            <CloudMenu
              items={cloudMenuItems}
              activeId={cloudMenuActive}
              label={t("facetShell.cloudMenu.label")}
              hint={t("facetShell.cloudMenu.hint")}
              status={cloudStatus}
              statusLabel={cloudStatusLabel}
              providerName={cloudProviderName}
              disabled={cloud.loading || cloudMenuItems.length === 0}
              onSelect={go}
            />
          )}
          {consoleItems.length > 0 && (
            <NavMenu
              label={t("facetNav.console")}
              testId="facet-nav-console"
              items={consoleItems}
              activeId={activeNav}
              hint={t("facetNav.consoleHint")}
              tone="ghost"
              panelWidth={208}
              onSelect={(next) => go(next.id)}
            />
          )}
          <button
            type="button"
            data-testid="facet-global-find-trigger"
            aria-label={t("globalFind.title")}
            aria-keyshortcuts="Meta+K Control+K"
            title={`${t("globalFind.trigger")} · ⌘K`}
            onClick={() => setFindOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <svg aria-hidden viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.4">
              <circle cx="7" cy="7" r="4.2" />
              <path d="m10.2 10.2 3 3" strokeLinecap="round" />
            </svg>
            <span className="hidden md:inline">{t("globalFind.trigger")}</span>
            <kbd className="hidden shrink-0 rounded border border-border px-1 font-mono text-[0.6rem] md:inline">⌘K</kbd>
          </button>
          <LocaleSwitcher />
          {user ? (
            <AccountMenu
              email={user.email}
              label={t("facetShell.account.menuLabel")}
              loggedInAs={t("facetShell.loggedInAs", { email: user.email })}
              items={accountItems}
              onSelect={onAccountSelect}
              logoutLabel={t("auth.logout")}
            />
          ) : loginEnabled ? (
            // Only offer a login the deployment can honour: without Logto the
            // link would 404, and the old code rendered it regardless.
            <Button size="sm" onClick={goLoginToWork}>
              {t("auth.login")}
            </Button>
          ) : null}
          <button
            type="button"
            data-testid="facet-header-toggle"
            aria-label={t("facetWorkbench.collapseHeader")}
            aria-expanded={true}
            title={t("facetWorkbench.collapseHeader")}
            onClick={toggleHeaderCollapsed}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground"
          >
            <svg aria-hidden viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="m4 10 4-4 4 4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      </header>
      ))}
      {!workbenchImmersiveActive && authError && (
        <div
          className="border-b border-border bg-warning/10 px-6 py-2 flex flex-wrap items-center gap-3"
          data-testid="facet-auth-error"
          role="alert"
        >
          <Icon name="alert-circle" size={16} className="text-warning shrink-0" />
          <span className="flex-1 text-sm text-warning">
            {t(`facetShell.loginBanner.${authError === "state" || authError === "token" ? authError : "generic"}`)}
          </span>
          <Button size="sm" onClick={goLoginToWork}>
            {t("facetShell.loginBanner.retry")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAuthError(null)}>
            {t("facetShell.loginBanner.dismiss")}
          </Button>
        </div>
      )}
      <main
        ref={scrollerRef}
        className={
          view === "chat" || view === "dashboards"
            ? "min-h-0 flex-1 overflow-hidden p-0"
            : "flex-1 overflow-auto p-6"
        }
      >
        {/* key={view} resets the boundary when tabs switch: a contained
            failure never leaks into the next view (spec: facet-platform,
            tabs still work after a contained failure). */}
        <ErrorBoundary key={view}>
          {/* One Suspense boundary for every lazy route view: the chunk loads
              behind a single quiet loading line (never a blank page); the
              boundary resets with ErrorBoundary's key={view} on tab switch. */}
          <Suspense
            fallback={
              <div
                className="flex items-center justify-center py-16 text-sm text-muted-foreground"
                data-testid="facet-view-loading"
                role="status"
                aria-live="polite"
              >
                {t("common.loading")}
              </div>
            }
          >
          {/* Path-addressed team console (add-pack-console): /t/<slug> is a
              shared link, so it wins over the hash-addressed views. A share
              page offers no write action and degrades on its own when 壹座 is
              unreachable — the market plane is unaffected. */}
          {slugFromPath(window.location.pathname) ? (
            <TeamConsoleView loginEnabled={loginEnabled} />
          ) : (
            <>
          {view === "intro" && <EntryView signedIn={Boolean(user)} />}
          {view === "home" && <HomeView email={user?.email} />}
          {view === "legalTerms" && <LegalView docType="terms" />}
          {view === "legalPrivacy" && <LegalView docType="privacy" />}
          {/* 对话面（conversation-multi-agent-ux 2.4）：同一 ChatPage，同 socket
              会话后端；未登录/无 provider 的失败态由该页按壹座口径给。 */}
          {view === "chat" && <ChatEntryView />}
          {view === "packs" && (
            <Container className="space-y-4">
              {/* One page-level h1 per view (the module's task name), the way
                  intro and the guide already do it. 两种看板不同名：市场保持
                  「智能体市场」，mine 子视图用「我的功能集」。 */}
              <h1 className="text-2xl font-semibold tracking-tight">
                {t(packsView === "mine" ? "facetShell.entries.mypacks" : "facetShell.entries.packs")}
              </h1>
              {/* 视图切换器（#/packs 内子视图，不新增顶层路由）：写 hash，
                  hashchange 是唯一改 state 的地方——刷新/深链同屏。 */}
              <div
                className="flex gap-2 border-b border-border"
                data-testid="facet-packs-view-switcher"
              >
                <button
                  type="button"
                  onClick={() => { window.location.hash = PACKS_MARKET_VIEW_HASH; }}
                  aria-current={packsView === "market" ? "page" : undefined}
                  className={`px-3 py-1.5 text-sm font-medium border-b-2 transition-colors ${
                    packsView === "market"
                      ? "border-primary text-primary"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                  data-testid="facet-packs-view-market"
                >
                  {t("facetShell.entries.packs")}
                </button>
                <button
                  type="button"
                  onClick={() => { window.location.hash = MYPACKS_VIEW_HASH; }}
                  aria-current={packsView === "mine" ? "page" : undefined}
                  className={`px-3 py-1.5 text-sm font-medium border-b-2 transition-colors ${
                    packsView === "mine"
                      ? "border-primary text-primary"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                  data-testid="facet-packs-view-mine"
                >
                  {t("facetShell.entries.mypacks")}
                </button>
              </div>

              {packsView === "mine" ? (
                user ? (
                  <div className="space-y-4" data-testid="facet-mypacks-with-cloud">
                    <MyPacksPanel />
                    {!cloudHidden && cloudViews.includes("packs") && (
                      <CloudSourceCard
                        views={cloudViews.map((id) => ({ id, label: t(`facetShell.entries.${id}`) }))}
                        providerName={cloudProviderName}
                        status={cloudStatus}
                        statusLabel={cloudStatusLabel}
                        title={t("facetShell.cloudMenu.sourceTitle")}
                        hint={t("facetShell.cloudMenu.sourceHint")}
                        marketLabel={t("facetShell.cloudMenu.sourceAction")}
                        onOpen={go}
                      />
                    )}
                  </div>
                ) : (
                  // 托管面匿名深链不空白：子视图渲染登录引导，壳层其余部分正常。
                  <section
                    className="border border-border rounded-lg p-4 space-y-2"
                    data-testid="facet-mypacks-login"
                  >
                    <h2 className="text-lg font-semibold">{t("facetShell.entries.mypacks")}</h2>
                    <p className="text-sm text-muted-foreground">{t("facetMine.mypacks.needLogin")}</p>
                    <Button size="sm" onClick={goLoginToWork}>{t("auth.login")}</Button>
                  </section>
                )
              ) : (
                <>
                  {/* The wave dashboard is not a market-page section: a pack that
                      declares `wave` renders it in its own console (ConsoleBody). */}
                  {/* The install next-step now lands in this page's own chat
                      window (facet-market-conversation-surface 2.2); 壹座 remains
                      the secondary "more" link, not the only way to talk. */}
                  {/* Fork deep link (add-agent-fork-lineage D5): cross-domain to
                      壹座 — facet renders the affordance, the write lands in the
                      user's 壹座 cell after SSO. */}
                  <PackMarketView
                    studioOrigin="https://platform.finddatatech.cloud"
                    // A wide viewport gets tiles and a filter rail
                    // (overhaul-facet-shell-ia-and-space D2/D5); 壹座 keeps the
                    // row-card defaults it has always rendered.
                    layout="tile"
                    filters="rail"
                    // 详情是独立地址（pack-detail-as-page 5.3）：市场只列表，
                    // 打开详情 = 写 hash，与目录页指向同一个地址、无来源参数。
                    onOpenDetail={(id) => { window.location.hash = `#/packs/${encodeURIComponent(id)}`; }}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t("facetShell.packsFootnote")} <code className="font-mono">{FACET_HELP_COMMAND}</code>
                  </p>
                </>
              )}
            </Container>
          )}
          {/* Every view sits on the same container grid (facet-platform: "one
              shared container grid"). The three tool views below shipped bare,
              so on a 1920 screen their content ran 1872px — wider than the
              container's own 1600 cap — while every sibling stopped at 1600.
              MCP's prose was the visible symptom; the author and admin faces
              had the same shape, unnoticed because they sit behind sign-in. */}
          {view === "catalog" && (
            <Container className="space-y-4">
              {/* 六物种一页（unify-material-catalog-page 1.x）；页签由 hash 的
                  ?species= 预选，#/mcp 重定向同样落在这里。 */}
              <CatalogView key={catalogSpecies} initialSpecies={catalogSpecies} />
            </Container>
          )}
          {view === "packDetail" && (
            <Container className="space-y-4">
              {/* 详情页（pack-detail-as-page 1.2）：交易可见性由**登录态**决定，
                  不由来源决定——两个入口指向同一个地址，无来源参数。 */}
              <PackDetailPage
                packId={packDetailId}
                canTrade={Boolean(user)}
                // facet 匿名壳没有安装面：部署/计费探测不在这里发。
                installSurface={false}
                studioOrigin="https://platform.finddatatech.cloud"
                // 页内开窗（facet-market-conversation-surface 2.2）：wizard 的
                // handoff path 只喂给窗口里的次级「去壹座做更多」链接，对话本身
                // 打本页的会话端点，不再 window.open 把人推走。
                onOpenChat={(target) => setChatTarget(target ?? "/chat")}
                // 返回来处（pack-detail-as-page 5.2）：从目录进来的回目录，页签与
                // 搜索词都在记下的那条 hash 里。深链直开（没记到来处）回市场。
                onBack={() => {
                  const back = returnHashRef.current;
                  if (back && back.startsWith("#/") && !back.startsWith("#/packs/")) window.location.hash = back;
                  else go("packs");
                }}
                onRequireLogin={() => { window.location.href = `/auth/login?rd=${encodeURIComponent(location.pathname + "#/packs/" + (packDetailId ?? ""))}`; }}
              />
            </Container>
          )}
          {view === "docs" && <DocsView />}
          {view === "domains" && <DomainsView />}
          {view === "abilities" && (
            <Container>
              <AbilityCatalogView surface="facet" backHref="#/domains" />
            </Container>
          )}
          {view === "abilitiesBoard" && (
            <Container>
              <AbilityPortfolioBoard surface="facet" backHref="#/domains" />
            </Container>
          )}
          {view === "abilityDetail" && (
            <Container>
              <AbilityDetailView
                surface="facet"
                abilityId={abilityDetailId ?? ""}
                backHref="#/abilities"
                openChat={() => {
                  window.location.hash = "#/chat";
                }}
              />
            </Container>
          )}
          {view === "domainDetail" && (
            <Container>
              <DomainDetailView id={domainDetailId ?? ""} />
            </Container>
          )}
          {view === "objects" && <ObjectDocsView />}
          {view === "objectDetail" && <ObjectDocDetailView id={objectDetailId ?? ""} />}
          {view === "mine" && (
            <Container>
              <MineView />
            </Container>
          )}
          {view === "curate" && (
            <Container>
              <CurateView />
            </Container>
          )}
          {view === "studio" && (
            <StudioView
              onExit={() => go("packs")}
              onOpenFleets={(fleetId) => {
                setPendingFleetId(fleetId ?? null);
                go("fleets");
              }}
            />
          )}
          {view === "fleets" && (
            <Container>
              <FleetsView initialFleetId={pendingFleetId} view={fleetView} />
            </Container>
          )}
          {view === "tide" && (
            <Container className="space-y-4">
              <h1 className="text-2xl font-semibold tracking-tight">{t("facetShell.entries.tide")}</h1>
              <HumanBoardView view={fleetView} basePath="#/tide" />
            </Container>
          )}
          {view === "dashboards" && (
            <PackWorkbenchView
              onImmersiveChange={onWorkbenchImmersive}
              onAskFacet={onAskFacetFromWorkbench}
            />
          )}
          {view === "workbench" && <WorkbenchView />}
          {view === "dashboardBoard" && <BoardWorkbenchView />}
          {view === "workbenchSpec" && <WorkbenchSpecView />}
          {view === "rbac" && <RbacView />}
          {view === "credentials" && <CredentialsView />}
          {view === "infra" && <InfraView />}
          {view === "expose" && <ExposeView />}
          {view === "comm" && (
            <Container>
              <CommCenterPage refHref={(href) => (href.startsWith("/") ? `#${href}` : href)} />
            </Container>
          )}
          {view === "settings" && (
            <SettingsView pane={settingsPane} user={user} loginEnabled={loginEnabled} />
          )}
            </>
          )}
          </Suspense>
        </ErrorBoundary>
        {/* Spec: the intro landing carries the full marketing footer (ladder,
            brand, mission); the tool views carry the filing-only footer. The
            workbench owns the full viewport and shows its provenance inside. */}
        {view === "intro" ? <PageFooter /> : view === "dashboards" ? null : <FilingFooter />}
      </main>
      {/* In-page conversation (facet-market-conversation-surface 2.2): the
          pack detail's chat step opens this panel, and its turn runs on
          /api/session — the same kernel session runtime the CLI uses. The
          "go to 壹座" affordance is the panel's secondary link, not the
          primary way to hold a conversation. */}
      {chatTarget !== null && (
        <Suspense fallback={null}>
          <ConversationWindow
            open
            onClose={() => setChatTarget(null)}
            title={t("facetShell.conversation.packTitle")}
            platformUrl={`${FACET_PLATFORM_ORIGIN}${chatTarget}`}
            gateway={FACET_CONVERSATION_GATEWAY}
            loginEnabled={loginEnabled}
          />
        </Suspense>
      )}
      {/* Workbench "Ask FACET": the same in-page conversation surface, scoped
          to the pack view the viewer is looking at (context line only; no
          pre-filled prompt or canned answer). */}
      {workbenchChatContext !== null && (
        <Suspense fallback={null}>
          <ConversationWindow
            open
            onClose={() => setWorkbenchChatContext(null)}
            title={t("facetWorkbench.askFacet")}
            context={workbenchChatContext}
            platformUrl={`${FACET_PLATFORM_ORIGIN}/chat`}
            gateway={FACET_CONVERSATION_GATEWAY}
            loginEnabled={loginEnabled}
          />
        </Suspense>
      )}
      {/* Toast host (reuse-facet-shadowing fix): AgentStudioPage and every
          component it embeds call showToast() on create/save/approve/cast
          success AND failure. This shell renders that page (the Studio face is
          hosted here), so without a host every one of those toasts — including
          a cast failure's 422 explanation — was a silent no-op on the supply
          domain. Same component + close label as 壹座's shell. */}
      <ToastV2Host closeLabel={t("common.close")} />
      {/* 全局检索：结果跳转由壳层决定（hash 直接写、外链整页跳），面板只给地址。
          条件挂载：面板是 ⌘K 才用的浮层，不进首屏 chunk（打开时现载）。 */}
      {findOpen && (
        <Suspense fallback={null}>
          <GlobalFindPalette
            open
            onClose={() => setFindOpen(false)}
            surface="facet"
            nav={[...primaryNav(Boolean(user)), ...consoleNav(Boolean(user))].map((item) => ({
              id: item.id,
              label: t(item.labelKey),
              href: item.hash,
            }))}
            onOpen={(href) => {
              if (href.startsWith("#")) {
                window.location.hash = href;
                return;
              }
              if (href.startsWith("/api/")) {
                window.open(href, "_blank", "noopener");
                return;
              }
              window.location.assign(href);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}