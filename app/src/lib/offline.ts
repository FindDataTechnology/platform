// 离线层的原生适配（openspec: S-mobile-offline-honest）。
//
// 规则全在内核 packages/core/src/mobile-offline.ts（缓存带 savedAt、没缓存是
// null 而不是空列表、只有传输层真抛错才算离线、重放 FIFO 且 409 记「已被先
// 裁定」）。这里只做三件原生的事：存储换成 AsyncStorage、探测换成 fetch、给
// 待办屏一组读写帮手。

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  MOBILE_CHAT_SCOPE,
  OUTBOX_STORAGE_KEY,
  cacheStorageKey,
  parseOutbox,
  parseTranscript,
  probeConnectivity,
  readCache,
  serializeOutbox,
  serializeTranscript,
  writeCache,
  type CachedRead,
  type ChatLine,
  type ConnectivityState,
  type MobileStore,
  type OutboxAction,
} from "@platform/core";

// Cache scope of the inbox screen (chat gets its own scope later; names unique).
export const INBOX_CACHE_SCOPE = "inbox";

export const mobileStore: MobileStore = {
  get: (key) => AsyncStorage.getItem(key),
  set: (key, value) => AsyncStorage.setItem(key, value),
  remove: (key) => AsyncStorage.removeItem(key),
};

// One light probe: only a thrown transport counts as offline (timeout is unknown,
// an HTTP answer is online even if it is a 5xx).
export function probe(baseUrl: string | null | undefined): Promise<ConnectivityState> {
  const base = (baseUrl ?? "").replace(/\/+$/, "");
  if (!base) return Promise.resolve("unknown");
  return probeConnectivity({
    url: `${base}/api/config`,
    fetchImpl: (url, init) => fetch(url, { method: init.method }),
  });
}

export function readInboxCache<T>(): Promise<CachedRead<T> | null> {
  return readCache<T>(mobileStore, cacheStorageKey(INBOX_CACHE_SCOPE));
}

export function writeInboxCache<T>(data: T): Promise<void> {
  return writeCache(mobileStore, cacheStorageKey(INBOX_CACHE_SCOPE), data);
}

export async function readOutbox(): Promise<OutboxAction[]> {
  return parseOutbox(await mobileStore.get(OUTBOX_STORAGE_KEY));
}

export async function writeOutbox(queue: OutboxAction[]): Promise<void> {
  await mobileStore.set(OUTBOX_STORAGE_KEY, serializeOutbox(queue));
}

// Chat transcript cache: same storage, its own scope, own schema. A broken or
// absent cache is null (never an empty conversation).
export async function readChatCache(): Promise<{ lines: ChatLine[]; savedAt: number } | null> {
  const raw = await mobileStore.get(cacheStorageKey(MOBILE_CHAT_SCOPE));
  return parseTranscript(typeof raw === "string" ? raw : null);
}

export async function writeChatCache(lines: ChatLine[], savedAt: number): Promise<void> {
  await mobileStore.set(cacheStorageKey(MOBILE_CHAT_SCOPE), serializeTranscript(lines, savedAt));
}
