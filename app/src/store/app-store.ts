// Non-secret app state, persisted with zustand: the connected instance, the
// current platform token, the locale choice, and the chat/work mode split
// (chat is the default — it works without any instance; work mode is the one
// that needs pairing). The Ed25519 private key and deviceId live in
// SecureStore (device-identity), and the chat sk- key lives in SecureStore
// (direct-llm) — this store holds only what a fresh launch needs.

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { ChatMode } from "@/lib/chat-mode";

export type Locale = "zh-CN" | "en";

interface AppState {
  baseUrl: string | null;
  token: string | null;
  email: string | null;
  locale: Locale | null;
  // Chat mode is the default surface (no pairing required); work mode is
  // entered explicitly and needs a paired instance.
  mode: ChatMode;
  // The chat error sink's landing field (core's setChatErrorSink) — the chat
  // page renders and clears it.
  lastChatError: string | null;
  // Pack-declared nav slugs from /api/config (mobile-tabs-follow-declared-
  // surfaces). null = no declared field / fetch failed ⇒ keep the old tabs.
  // Not persisted: it is live deployment config, refetched on boot/foreground.
  declaredNav: string[] | null;
  connect: (baseUrl: string, token: string, email: string) => void;
  setToken: (token: string) => void;
  setLocale: (locale: Locale) => void;
  setMode: (mode: ChatMode) => void;
  setDeclaredNav: (declaredNav: string[] | null) => void;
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
      mode: "chat",
      lastChatError: null,
      declaredNav: null,
      connect: (baseUrl, token, email) => set({ baseUrl, token, email }),
      setToken: (token) => set({ token }),
      setLocale: (locale) => set({ locale }),
      setMode: (mode) => set({ mode }),
      setDeclaredNav: (declaredNav) => set({ declaredNav }),
      clearChatError: () => set({ lastChatError: null }),
      // Unbinding drops the instance identity; the app falls back to the
      // always-available chat mode instead of trapping on the pairing wall.
      disconnect: () =>
        set({ baseUrl: null, token: null, email: null, lastChatError: null, declaredNav: null, mode: "chat" }),
    }),
    {
      name: "yizuo.app",
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({ baseUrl: s.baseUrl, token: s.token, email: s.email, locale: s.locale, mode: s.mode }),
    },
  ),
);
