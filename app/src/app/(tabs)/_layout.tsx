// The tab shell is mode-aware (openspec: split-mobile-chat-and-work-modes 2.1).
// Chat is the DEFAULT surface and needs no pairing — an unpaired launch lands
// on the local chat tab, never the pairing wall. Work mode is entered
// explicitly and needs a paired instance; pairing only appears on that path.
// The whole redirect policy lives in tabsRedirect (lib/chat-mode.ts) so tests
// pin it. Pack-declared entries (currently 智语) still follow /api/config's
// resolvedLayout.declared and render only in work mode.

import { Tabs, Redirect, usePathname } from "expo-router";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { palette } from "@/components/palette";
import { tabDeclared } from "@/lib/declared-surfaces";
import { inboxBadgeLabel } from "@/lib/inbox-badge";
import { useInboxWaiting } from "@/lib/inbox-waiting";
import { tabsRedirect } from "@/lib/chat-mode";
import { useAppStore } from "@/store/app-store";

function TabIcon({ glyph, focused }: { glyph: string; focused: boolean }) {
  return (
    <Text style={{ fontSize: 18, textAlign: "center", color: focused ? palette.primary : palette.muted }}>
      {glyph}
    </Text>
  );
}

export default function TabsLayout() {
  const { t } = useTranslation();
  const mode = useAppStore((s) => s.mode);
  const paired = useAppStore((s) => Boolean(s.baseUrl && s.token));
  const declaredNav = useAppStore((s) => s.declaredNav);
  const pathname = usePathname();
  // Mode drives navigation: chat is the default (no pairing needed), work
  // requires a paired instance. Inbox badge polls only when paired (it is a
  // work-mode signal, 404/absent ⇒ no badge, never a fabricated 0).
  const redirect = tabsRedirect(mode, paired, pathname ?? "/");
  const inWork = mode === "work";
  const zhiyuVisible = inWork && tabDeclared(declaredNav, "zhiyu");
  const zhiyuBlocked = inWork && !zhiyuVisible && pathname.startsWith("/zhiyu");

  // Hooks MUST run before any conditional return (same order every render).
  useInboxWaiting(paired);
  const inboxWaiting = useAppStore((s) => s.inboxWaiting);
  const inboxBadge = inboxBadgeLabel(inboxWaiting);

  if (redirect) return <Redirect href={redirect} />;
  // A deep link into an uninstalled pack's tab lands on the work home, never a
  // blank shell (the screen still exists but its surface is not declared).
  if (zhiyuBlocked) return <Redirect href="/work" />;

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
      <Tabs.Screen
        name="index"
        options={
          inWork
            ? { href: null }
            : {
                title: t("tabs.chat"),
                tabBarIcon: ({ focused }) => <TabIcon glyph="◎" focused={focused} />,
              }
        }
      />
      <Tabs.Screen
        name="work"
        options={
          inWork
            ? {
                title: t("tabs.work"),
                tabBarIcon: ({ focused }) => <TabIcon glyph="▣" focused={focused} />,
              }
            : { href: null }
        }
      />
      {/* 项目：手机端只读列表（与小程序同一页语义）。只在配对后的工作模式出现，
          缓存模式下没有实例可列。 */}
      <Tabs.Screen
        name="projects"
        options={
          inWork
            ? {
                title: t("tabs.projects"),
                tabBarIcon: ({ focused }) => <TabIcon glyph="▤" focused={focused} />,
              }
            : { href: null }
        }
      />
      <Tabs.Screen
        name="inbox"
        options={
          inWork
            ? {
                title: t("tabs.inbox"),
                tabBarBadge: inboxBadge,
                tabBarIcon: ({ focused }) => <TabIcon glyph="☑" focused={focused} />,
              }
            : { href: null }
        }
      />
      <Tabs.Screen
        name="cron"
        options={
          inWork
            ? {
                title: t("tabs.cron"),
                tabBarIcon: ({ focused }) => <TabIcon glyph="⏱" focused={focused} />,
              }
            : { href: null }
        }
      />
      <Tabs.Screen
        name="resources"
        options={
          inWork
            ? {
                title: t("tabs.resources"),
                tabBarIcon: ({ focused }) => <TabIcon glyph="▦" focused={focused} />,
              }
            : { href: null }
        }
      />
      <Tabs.Screen
        name="zhiyu"
        options={
          zhiyuVisible
            ? {
                title: t("tabs.zhiyu"),
                tabBarIcon: ({ focused }) => <TabIcon glyph="◈" focused={focused} />,
              }
            : { href: null }
        }
      />
    </Tabs>
  );
}
