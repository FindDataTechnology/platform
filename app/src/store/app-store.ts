// Non-secret app state, persisted with zustand: the connected instance, the
// current platform token, and the locale choice. The Ed25519 private key and
// deviceId live in SecureStore (device-identity), NOT here — this store holds
// only what a fresh launch needs before the silent exchange re-mints a token.

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";

export type Locale = "zh-CN" | "en";

interface AppState {
  baseUrl: string | null;
  token: string | null;
  email: string | null;
  locale: Locale | null;
  // The chat error sink's landing field (core's setChatErrorSink) — the chat
  // page renders and clears it.
  lastChatError: string | null;
  // Pack-declared nav slugs from /api/config (mobile-tabs-follow-declared-
  // surfaces). null = no declared field / fetch failed ⇒ keep the old tabs.
  // Not persisted: it is live deployment config, refetched on boot/foreground.
  declaredNav: string[] | null;
  // Live 等你 count for the 待办 tab badge (wire-mobile-gaps-found-in-audit).
  // null = unknown / absent endpoint: the badge renders nothing, never a fake 0.
  // Not persisted: a fresh launch re-derives it from /api/inbox.
  inboxWaiting: number | null;
  connect: (baseUrl: string, token: string, email: string) => void;
  setToken: (token: string) => void;
  setLocale: (locale: Locale) => void;
  setDeclaredNav: (declaredNav: string[] | null) => void;
  setInboxWaiting: (inboxWaiting: number | null) => void;
  clearChatError: () => void;
  disconnect: () => void;
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      baseUrl: null,
      token: null,
      email: null,
      locale: null,
      lastChatError: null,
      declaredNav: null,
      inboxWaiting: null,
      connect: (baseUrl, token, email) => set({ baseUrl, token, email }),
      setToken: (token) => set({ token }),
      setLocale: (locale) => set({ locale }),
      setDeclaredNav: (declaredNav) => set({ declaredNav }),
      setInboxWaiting: (inboxWaiting) => set({ inboxWaiting }),
      clearChatError: () => set({ lastChatError: null }),
      disconnect: () =>
        set({ baseUrl: null, token: null, email: null, lastChatError: null, declaredNav: null, inboxWaiting: null }),
    }),
    { name: "yizuo.app", storage: createJSONStorage(() => AsyncStorage), partialize: (s) => ({ baseUrl: s.baseUrl, token: s.token, email: s.email, locale: s.locale }) },
  ),
);
