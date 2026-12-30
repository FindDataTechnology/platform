// RN binding for chat mode's pure client (chat-mode.ts). expo-secure-store is
// the ONLY place the sk- key lives; the app's fetch is the only transport. No
// cell, no WS, no pairing. The logger receives already-redacted lines — the
// full key never reaches console/logcat/crash reports.

import * as SecureStore from "expo-secure-store";
import {
  CHAT_KEY_STORE_KEY,
  WANXING_BASE_DEFAULT,
  createChatClient,
  type ChatKeyStore,
} from "./chat-mode";

export const CHAT_STORAGE_KEY = CHAT_KEY_STORE_KEY;

// Keychain / Keystore via expo-secure-store; the slot holds the bare key.
const secureKeyStore: ChatKeyStore = {
  async get(key) {
    return SecureStore.getItemAsync(key);
  },
  async set(key, value) {
    await SecureStore.setItemAsync(key, value);
  },
  async remove(key) {
    await SecureStore.deleteItemAsync(key);
  },
};

export const chatClient = createChatClient({
  keyStore: secureKeyStore,
  fetchImpl: (url, init) => fetch(url, init),
  baseUrl: WANXING_BASE_DEFAULT,
  // Diagnostics are key-free by construction (redactKey masks the middle).
  logger: (line) => console.log(line),
});
