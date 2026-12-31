// The tab shell is mode-aware (openspec: split-mobile-chat-and-work-modes).
// Chat is the DEFAULT surface and needs no pairing — an unpaired launch lands
// on the local chat tab, never the pairing wall. Work mode is entered
// explicitly and needs a paired instance; pairing only appears on that path.
// The whole redirect policy lives in tabsRedirect (lib/chat-mode.ts) so tests
// pin it. Pack-declared entries (currently 智语) still follow /api/config's
// resolvedLayout.declared and are reachable only in work mode.
//
// WHICH tabs exist is not decided here any more (S-mobile-shell-one-nav A1/A4):
// the four primaries come from @platform/core via lib/mobile-entries.ts — the
// same list the web bottom bar and the mini program's tabBar use. This file
// only maps a kernel target to an expo-router screen name and adds the
// trailing 「更多」 control (work mode) that holds the work-mode secondary
// surfaces (定时任务 / 智语 / 控制面). That is why the work-mode bar is five
// slots and stays five when the 智语 pack is installed — previously it grew a
// sixth.
//
// Chat mode has no instance behind it, so its bar is the single 对话 tab and
// everything else is registered hidden (href: null) — a deep link still
// resolves, it just is not offered as a tab.

import { Tabs, Redirect, usePathname } from "expo-router";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { usePalette } from "@/components/palette";
import { tabDeclared } from "@/lib/declared-surfaces";
import { inboxBadgeLabel } from "@/lib/inbox-badge";
import { useInboxWaiting } from "@/lib/inbox-waiting";
import { tabsRedirect } from "@/lib/chat-mode";
import { type AppTabEntry, appReadyEntries } from "@/lib/mobile-entries";
import { useAppStore } from "@/store/app-store";

function TabIcon({ glyph, focused }: { glyph: string; focused: boolean }) {
  const palette = usePalette();
  return (
    <Text style={{ fontSize: 18, textAlign: "center", color: focused ? palette.primary : palette.muted }}>
      {glyph}
    </Text>
  );
}

/** The glyph per kernel primary slug (label comes from i18n `tabs.<slug>`). */
const TAB_GLYPHS: Record<string, string> = { chat: "◎", projects: "▤", machines: "▥", inbox: "☑" };

/** Every screen that lives under (tabs)/ — hidden ones must still be declared. */
const ALL_SCREEN_NAMES = ["index", "work", "projects", "facet-work", "inbox", "cron", "resources", "zhiyu"];

/**
 * expo-router screen name for a kernel entry. The primary slug `chat` has two
 * faces: the local single-turn chat is (tabs)/index (chat mode), and the
 * paired instance chat is (tabs)/work (work mode). Same chat slot either way.
 */
function screenNameFor(entry: AppTabEntry, inWork: boolean): string {
  if (entry.slug === "chat") return inWork ? "work" : "index";
  return String(entry.target).replace(/^\/+/, "");
}

export default function TabsLayout() {
  const palette = usePalette();
  const { t } = useTranslation();
  const mode = useAppStore((s) => s.mode);
  const paired = useAppStore((s) => Boolean(s.baseUrl && s.token));
  const declaredNav = useAppStore((s) => s.declaredNav);
  const pathname = usePathname();
  const redirect = tabsRedirect(mode, paired, pathname ?? "/");
  const inWork = mode === "work";
  const zhiyuVisible = inWork && tabDeclared(declaredNav, "zhiyu");
  const zhiyuBlocked = inWork && !zhiyuVisible && pathname.startsWith("/zhiyu");

  // Hooks MUST run before any conditional return (same order every render).
  useInboxWaiting(paired);
  const inboxWaiting = useAppStore((s) => s.inboxWaiting);
  const inboxBadge = inboxBadgeLabel(inboxWaiting);

  if (redirect) return <Redirect href={redirect} />;
  // A deep link into an uninstalled pack's screen lands on the work home, never
  // a blank shell (the screen still exists but its surface is not declared).
  if (zhiyuBlocked) return <Redirect href="/work" />;

  const primary = appReadyEntries().map((entry) => ({ entry, name: screenNameFor(entry, inWork) }));
  const shown = new Set(primary.map((p) => p.name));
  // 「更多」 (MOBILE_MORE_CONTROL) — the trailing control, work mode only: the
  // library screen doubles as the hub for the secondary work surfaces.
  const showMore = inWork;
  if (showMore) shown.add("resources");
  const hidden = ALL_SCREEN_NAMES.filter((name) => !shown.has(name));

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: palette.primary,
        tabBarInactiveTintColor: palette.muted,
        tabBarStyle: { backgroundColor: palette.paper },
        tabBarLabelStyle: { fontSize: 11 },
      }}
    >
      {primary.map(({ entry, name }) => (
        <Tabs.Screen
          key={name}
          name={name}
          options={{
            title: t(`tabs.${entry.slug}`),
            ...(entry.slug === "inbox" ? { tabBarBadge: inboxBadge } : {}),
            tabBarIcon: ({ focused }) => <TabIcon glyph={TAB_GLYPHS[entry.slug] ?? "•"} focused={focused} />,
          }}
        />
      ))}
      {showMore ? (
        <Tabs.Screen
          name="resources"
          options={{
            title: t("tabs.more"),
            tabBarIcon: ({ focused }) => <TabIcon glyph="▦" focused={focused} />,
          }}
        />
      ) : null}
      {hidden.map((name) => (
        <Tabs.Screen key={name} name={name} options={{ href: null }} />
      ))}
    </Tabs>
  );
}
