// The tab shell: 对话 / 待办 / 定时 / 资源 are kernel tabs and always render.
// Pack-declared entries (currently 智语) render only when /api/config's
// resolvedLayout.declared names them (mobile-tabs-follow-declared-surfaces);
// when the server ships no declared field the pre-change list is kept whole.
// The pairing gate redirects here pre-pairing, so tabs never render without an
// instance.

import { Tabs, Redirect, usePathname } from "expo-router";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { palette } from "@/components/palette";
import { tabDeclared } from "@/lib/declared-surfaces";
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
  const paired = useAppStore((s) => Boolean(s.baseUrl && s.token));
  const declaredNav = useAppStore((s) => s.declaredNav);
  const pathname = usePathname();
  const zhiyuVisible = tabDeclared(declaredNav, "zhiyu");
  if (!paired) return <Redirect href="/pair" />;
  // A deep link into an uninstalled pack's tab lands on chat, never a blank
  // shell (the screen still exists but its surface is not declared).
  if (!zhiyuVisible && pathname.startsWith("/zhiyu")) return <Redirect href="/" />;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: palette.primary,
        tabBarInactiveTintColor: palette.muted,
        tabBarStyle: { backgroundColor: palette.paper },
        tabBarLabelStyle: { fontSize: 11 },
      }
      }
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t("tabs.chat"),
          tabBarIcon: ({ focused }) => <TabIcon glyph="◎" focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="inbox"
        options={{
          title: t("tabs.inbox"),
          tabBarIcon: ({ focused }) => <TabIcon glyph="☑" focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="cron"
        options={{
          title: t("tabs.cron"),
          tabBarIcon: ({ focused }) => <TabIcon glyph="⏱" focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="resources"
        options={{
          title: t("tabs.resources"),
          tabBarIcon: ({ focused }) => <TabIcon glyph="▦" focused={focused} />,
        }}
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
