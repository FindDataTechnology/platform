// React bindings for the deployment-config store (web/src/lib/app-config-store.ts).
// The store holds and fetches the config; this file only adapts it to hooks, and
// re-exports the store's API so existing importers keep working.
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { getAppConfig, subscribeAppConfig, type AppConfig } from "../lib/app-config-store";

export type { AppConfig };
export { loadAppConfig } from "../lib/app-config-store";

export function useAppConfig(): AppConfig {
  return useSyncExternalStore(subscribeAppConfig, getAppConfig, getAppConfig);
}

// The two strings every name-bearing surface interpolates: `brand` names the
// deployment (sidebar, login card, document title), `assistant` names the agent
// that answers (turn header, composer placeholder). One configured name fills
// both, and each locale keeps its own shape around it — a configured "FD" reads
// "FD" in the sidebar and "FD 助手" / "FD Assistant" above a turn, exactly as
// the default "Platform" / "Platform 助手" pair does.
export function useBranding(): { brand: string; assistant: string } {
  const { assistantName } = useAppConfig();
  const { t } = useTranslation();
  const brand = assistantName || t("assistant.brand");
  return { brand, assistant: t("assistant.name", { brand }) };
}
