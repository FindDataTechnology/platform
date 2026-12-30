/**
 * MobileTabBar — the phone (and by extension miniapp/native webview) primary
 * navigation. Below `md` the rail becomes a drawer, which is a two-tap path to
 * anything: the app has no thumb-reachable root. This bar restores the four
 * primary surfaces the registry already names (对话 / 项目 / 机器 / 待办) plus
 * 「更多」 which opens the same drawer, so the desktop rail and the phone bar
 * can never disagree about which surfaces exist or what they are called.
 *
 * Deliberately NOT rendered on /chat: the composer owns the bottom edge there,
 * and a second fixed bar would either cover the send button or steal its taps.
 * The chat header keeps its own drawer toggle.
 *
 * Hit targets: every tab is ≥44×44pt (min-h-11) — the viewport gate
 * (scripts/mobile-viewport-gate.mjs) fails the build otherwise.
 */
import { NavLink, useLocation } from "react-router-dom";
import { MessageSquare, MoreHorizontal } from "lucide-react";
import { MOBILE_PRIMARY_SLUGS, mobileEntrySurfaces, NAV_GLYPH_IDS } from "@platform/core";
import { useTranslation } from "react-i18next";
import { GLYPH_COMPONENTS } from "@/components/Sidebar";

// The bar order is NOT declared here any more: @platform/core owns the phone's
// primary entry list (lib/mobile-entries), and the native app + miniapp read the
// same list. Re-exported only so existing imports keep working.
export { MOBILE_PRIMARY_SLUGS };

export function MobileTabBar({ onMore }: { onMore: () => void }) {
  const { t } = useTranslation();
  const location = useLocation();
  if (location.pathname.startsWith("/chat")) return null;

  // Throws (in dev) if a slug ever stops being a reserved nav surface, instead
  // of silently rendering a bar with a missing entry.
  const entries = mobileEntrySurfaces();

  return (
    <nav
      data-testid="mobile-tabbar"
      aria-label={t("nav.primaryMobile")}
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
    >
      {entries.map((entry) => {
        const glyphId = NAV_GLYPH_IDS[entry.slug as keyof typeof NAV_GLYPH_IDS] ?? "message-square";
        const Icon = GLYPH_COMPONENTS[glyphId] ?? MessageSquare;
        return (
          <NavLink
            key={entry.slug}
            to={`/${entry.slug}`}
            data-testid={`tab-${entry.testId ?? entry.slug}`}
            className={({ isActive }) =>
              `flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] leading-none transition-colors ${
                isActive ? "font-medium text-primary" : "text-muted-foreground"
              }`
            }
          >
            <Icon className="h-5 w-5" aria-hidden="true" />
            <span>{t(entry.i18nKey)}</span>
          </NavLink>
        );
      })}
      <button
        type="button"
        onClick={onMore}
        data-testid="tab-more"
        className="flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] leading-none text-muted-foreground transition-colors"
      >
        <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
        <span>{t("nav.more")}</span>
      </button>
    </nav>
  );
}
