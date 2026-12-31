// Root layout: init i18n once, then route. Chat mode is the default surface
// and needs no instance; work mode's tab shell redirects to /pair only when a
// paired instance is required. Share and pair stay reachable standalone.

import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { initI18n } from "@/i18n";
import { useAppStore } from "@/store/app-store";

// Custom boundary: keeps the stock retry UI and shows the JS stack so a failed
// CI screenshot/log names the crashing module (release builds have no Metro).
export { AppErrorBoundary as ErrorBoundary } from "@/components/AppErrorBoundary";

export default function RootLayout() {
  initI18n();
  const { i18n } = useTranslation();
  useEffect(() => {
    const unsub = useAppStore.subscribe((s) => {
      if (s.locale && s.locale !== i18n.language) void i18n.changeLanguage(s.locale);
    });
    return unsub;
  }, [i18n]);

  return (
    <>
      {/* v1 is light-only (grill decision): the bar stays dark-on-light. */}
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false }} />
    </>
  );
}
