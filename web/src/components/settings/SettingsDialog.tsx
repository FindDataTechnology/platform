// SettingsDialog — the modal that hosts every configuration surface.
//
// Routed, not stateful: `/settings/:section` drives it, so a section is
// deep-linkable, the back button walks section history, and legacy routes can
// redirect into it. App.tsx renders this as a sibling of <Routes> and keeps the
// underlying view mounted beneath, which is the whole point — you change a
// model and land back in your conversation, scroll position intact.
//
// Dismissal always navigates to the background location rather than calling
// history.back(), so a deep-linked open (no background) lands on /chat instead
// of leaving the app.

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { DEFAULT_SECTION, SETTINGS_SECTIONS, propsForSlug, sectionMatchesSlug, settingsPath, type SettingsGroup } from "./sections";
import { useAppConfig } from "@/hooks/useAppConfig";
import { useAuthStore } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";

// Focusable descendants, for the focus trap — the SHARED contract from
// ui/dialog (the trap itself stays bespoke: it yields to nested dialogs and
// focuses the active section, neither of which ui/dialog does).
import { FOCUSABLE_SELECTOR as FOCUSABLE } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function SettingsDialog({ backgroundPath }: { backgroundPath: string }) {
  const { t } = useTranslation();
  const { section: slug } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const panelRef = useRef<HTMLDivElement>(null);
  // The element focused before the modal opened, restored on close.
  const returnFocusRef = useRef<Element | null>(null);
  const auth = useAuthStore();
  const appConfig = useAppConfig();

  // Auth-on: admin-only sections (branding, user roles) are hidden from
  // non-admins, and deep links to them fall through to the first visible
  // section. Auth-off: every section shows (the server routes are open then
  // too). The composed answer comes from the server (`isAdmin`, which folds in
  // the stored role flag alongside ADMIN_GROUPS); the local group check is the
  // fallback for older servers that do not report the field.
  const authOn = auth.mode !== null && auth.mode !== "none";
  const adminGroups = auth.adminGroups ?? ["admin"];
  const isAdmin =
    auth.isAdmin ?? Boolean(auth.groups?.some?.((g) => adminGroups.includes(g)));
  // The section list the server resolved (layout-configuration) is the
  // primary filter — it already folded in the deployment/role/user layers and
  // the admin + marketplace facts. Without it (older server) the local
  // adminOnly check stands, unchanged from before.
  const sections = useMemo(() => {
    const resolved = appConfig.resolvedLayout?.settings;
    if (!resolved) return SETTINGS_SECTIONS.filter((s) => !s.adminOnly || !authOn || isAdmin);
    const bySlug = new Map(SETTINGS_SECTIONS.map((s) => [s.slug, s]));
    return resolved
      .map((slug) => bySlug.get(slug))
      .filter((s): s is (typeof SETTINGS_SECTIONS)[number] => Boolean(s));
  }, [appConfig.resolvedLayout, authOn, isAdmin]);
  // Filter the RESOLVED list only — search must never widen what the layout
  // decided (a hidden section cannot be found by typing its name). Labels are
  // matched in the active locale, which is what the user is reading.
  const [query, setQuery] = useState("");
  const visibleSections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sections;
    return sections.filter((s) => t(s.labelKey).toLowerCase().includes(q));
  }, [sections, query, t]);
  // Group membership is the source of the headings: render each group
  // contiguously, heading once. (Deriving headings from "group changed since
  // the previous array entry" broke the moment two groups interleaved.)
  const groupedSections = useMemo(() => {
    const out: { group: SettingsGroup; items: typeof sections }[] = [];
    for (const section of visibleSections) {
      const last = out[out.length - 1];
      if (last && last.group === section.group) last.items.push(section);
      else out.push({ group: section.group, items: [section] });
    }
    return out;
  }, [visibleSections]);
  // The registry always contains at least the General section, so the chain
  // resolves; the bang keeps TS from narrowing through two runtime fallbacks.
  // Alias slugs (the merged Tools & Skills section) match their section too.
  const active = useMemo(
    () =>
      sections.find((s) => sectionMatchesSlug(s, slug)) ??
      sections.find((s) => s.slug === DEFAULT_SECTION) ??
      sections[0]!,
    [sections, slug],
  );
  // The sub-view props follow the slug used: opening via the `skills` alias
  // lands on the skills view of the merged section.
  const activeProps = propsForSlug(active, slug);

  const close = useCallback(() => {
    navigate(backgroundPath, { replace: true });
  }, [navigate, backgroundPath]);

  // Normalize an unknown or missing slug to the canonical URL, so the address
  // bar never shows a section that is not the one being rendered. Alias slugs
  // stay in the address bar — each alias carries its own sub-view state, and
  // normalizing it away would lose that on reload.
  useEffect(() => {
    if (!sectionMatchesSlug(active, slug)) {
      navigate(settingsPath(active.slug), {
        replace: true,
        state: location.state,
      });
    }
  }, [slug, active, navigate, location.state]);

  // Capture the trigger, move focus into the panel, restore on unmount.
  // Focus the ACTIVE section rather than the first focusable element — on a
  // deep link to /settings/mcp the first element is the General button, which
  // would leave a focus ring on General while MCP is the selected pane.
  useEffect(() => {
    returnFocusRef.current = document.activeElement;
    const panel = panelRef.current;
    const visible = (el: HTMLElement) => el.offsetParent !== null;
    // The desktop rail and the mobile tab strip both render a data-active
    // button; focus the one that is actually visible in the current layout.
    const activeButton = panel
      ? Array.from(panel.querySelectorAll<HTMLElement>('[data-active="true"]')).find(visible)
      : undefined;
    const target =
      activeButton ??
      (panel
        ? Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).find(visible)
        : undefined);
    target?.focus();
    return () => {
      (returnFocusRef.current as HTMLElement | null)?.focus?.();
    };
  }, []);

  // Keep the active mobile tab visible in the horizontal strip (deep links
  // to 用户角色/系统状态 start at the far end of the tab list).
  // biome-ignore lint/correctness/useExhaustiveDependencies: slug/query/visibleSections.length are deliberate triggers; the active tab is read from the DOM.
  useEffect(() => {
    const nav = panelRef.current?.querySelector<HTMLElement>('[data-testid="settings-nav-mobile"]');
    const activeTab = nav?.querySelector<HTMLElement>('[data-active="true"]');
    if (!nav || !activeTab || nav.offsetParent === null) return;
    const navRect = nav.getBoundingClientRect();
    const tabRect = activeTab.getBoundingClientRect();
    if (tabRect.left < navRect.left || tabRect.right > navRect.right) {
      nav.scrollLeft += tabRect.left - navRect.left - (navRect.width - tabRect.width) / 2;
    }
  }, [slug, query, visibleSections.length]);

  // Escape closes; Tab cycles within the panel. When a nested dialog is open
  // inside a section pane (e.g. the channels section's add-bot dialog), it
  // owns Escape and focus — Radix layers dismiss topmost-first, and the
  // modal-level trap must not fight it or close the whole modal out from
  // under the nested dialog. Radix portals dialogs to document.body, so the
  // lookup is document-wide; this panel itself carries no data-state, so it
  // can never match.
  useEffect(() => {
    const nestedDialogOpen = () =>
      Boolean(document.querySelector('[role="dialog"][data-state="open"]'));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (nestedDialogOpen()) return;
        e.preventDefault();
        close();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      if (nestedDialogOpen()) return;
      const nodes = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null,
      );
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);

  const Section = active.Component;

  return (
    <div className="fixed inset-0 z-50" data-testid="settings-dialog">
      {/* Backdrop and centering wrapper are ONE element. As two, the centering
          wrapper sat on top and swallowed every click meant for the backdrop,
          so clicking outside the panel did nothing. */}
      <div
        className="fixed inset-0 flex items-center justify-center bg-scrim p-2 backdrop-blur-sm md:p-4"
        data-testid="settings-backdrop"
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={t("settings.title")}
          data-testid="settings-panel"
          data-section={active.slug}
          className="flex h-[calc(100dvh-1rem)] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-border bg-card shadow-2xl md:h-[min(85vh,44rem)] md:flex-row"
        >
          {/* Below md the 208px rail would leave ~148px for content in a 390px
              viewport (measured 2026-12-25: locale select clipped to 68px of
              overflow). The panel becomes a near-full-height sheet with a
              searchable horizontal tab strip; desktop keeps the rail. */}
          <div className="flex shrink-0 flex-col border-b border-border md:hidden" data-testid="settings-mobile-head">
            <div className="flex items-center gap-2 px-3 py-2">
              <span className="shrink-0 text-sm font-semibold text-foreground">{t("settings.title")}</span>
              <Input recipe="field.xs"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("settings.searchPlaceholder")}
                aria-label={t("settings.searchPlaceholder")}
                data-testid="settings-search-mobile"
                className="min-w-0 flex-1"
              />
              <Button recipe="icon.sm"
                type="button"
                onClick={close}
                data-testid="settings-close-mobile"
                aria-label={t("common.close")}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            {visibleSections.length === 0 ? (
              <p className="px-3 pb-2 text-xs text-muted-foreground" data-testid="settings-search-empty-mobile">
                {t("settings.searchEmpty")}
              </p>
            ) : (
              <nav
                className="flex gap-1 overflow-x-auto px-2 pb-2"
                data-testid="settings-nav-mobile"
                aria-label={t("settings.title")}
              >
                {visibleSections.map((s) => {
                  const Icon = s.icon;
                  const isActive = sectionMatchesSlug(s, slug);
                  return (
                    <Button variant="bare"
                      key={s.slug}
                      type="button"
                      data-testid={`${s.testId}-mobile`}
                      data-active={isActive ? "true" : "false"}
                      onClick={() => navigate(settingsPath(s.slug), { state: location.state })}
                      className={cn(
                        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground",
                        "hover:bg-muted hover:text-foreground",
                        isActive &&
                          "bg-primary/12 font-medium text-primary hover:bg-primary/15 hover:text-primary",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      {t(s.labelKey)}
                    </Button>
                  );
                })}
              </nav>
            )}
          </div>
          <nav
            className="hidden w-52 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border p-2 md:flex"
            data-testid="settings-nav"
          >
            <div className="px-2 pb-2 pt-1 text-sm font-semibold text-foreground">
              {t("settings.title")}
            </div>
            {/* 节内搜索 (restructure-yizuo-ia): two hard rules — it filters the
                already-resolved list (never re-reveals a hidden section), and an
                empty result states so instead of rendering a blank rail. */}
            <div className="px-1 pb-1">
              <Input recipe="field.xs"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("settings.searchPlaceholder")}
                aria-label={t("settings.searchPlaceholder")}
                data-testid="settings-search"
              />
            </div>
            {visibleSections.length === 0 ? (
              <p className="px-2 py-3 text-xs text-muted-foreground" data-testid="settings-search-empty">
                {t("settings.searchEmpty")}
              </p>
            ) : null}
            {groupedSections.map((group) => (
              <div key={`group-${group.group}`} className="flex flex-col gap-0.5">
                <div
                  className="micro-label px-2 pb-1 pt-2 font-semibold text-muted-foreground/70 first:pt-1"
                  data-testid={`settings-group-${group.group}`}
                >
                  {t(`settings.groups.${group.group}`)}
                </div>
                {group.items.map((s) => {
                  const Icon = s.icon;
                  const isActive = sectionMatchesSlug(s, slug);
                  return (
                    <Button variant="bare"
                      key={s.slug}
                      type="button"
                      data-testid={s.testId}
                      data-active={isActive ? "true" : "false"}
                      onClick={() => navigate(settingsPath(s.slug), { state: location.state })}
                      className={cn(
                        "flex items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-muted-foreground",
                        "hover:bg-muted hover:text-foreground",
                        isActive &&
                          "bg-primary/12 font-medium text-primary hover:bg-primary/15 hover:text-primary",
                      )}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {t(s.labelKey)}
                    </Button>
                  );
                })}
              </div>
            ))}
          </nav>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="hidden shrink-0 justify-end border-b border-border p-2 md:flex">
              <Button recipe="icon.sm"
                type="button"
                onClick={close}
                data-testid="settings-close"
                aria-label={t("common.close")}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto" data-testid="settings-content">
              <Suspense
                fallback={
                  <div className="p-6 text-sm text-muted-foreground">{t("common.loading")}</div>
                }
              >
                <Section {...(activeProps ?? {})} />
              </Suspense>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
