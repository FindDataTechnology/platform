// 离线层的小程序适配（openspec: S-mobile-offline-honest）。
//
// 规则本身在内核 packages/core/src/mobile-offline.ts：缓存要带 savedAt、没缓存
// 是 null 而不是空列表、只有传输层真抛错才说「离线」、重放严格 FIFO 且 409 记
// 成「已被先裁定」。这里只做三件属于小程序的事——存储换成 Taro 同步缓存、探测
// 换成 Taro.request、以及给页面一组读写帮手。

import Taro from "@tarojs/taro";
import {
  MOBILE_CHAT_SCOPE,
  OUTBOX_STORAGE_KEY,
  cacheStorageKey,
  parseTranscript,
  serializeTranscript,
  parseOutbox,
  probeConnectivity,
  readCache,
  serializeOutbox,
  writeCache,
  type CachedRead,
  type ChatLine,
  type ConnectivityState,
  type MobileStore,
  type OutboxAction,
} from "@platform/core";
import { baseUrl } from "./config";

/** 待办页的缓存作用域（对话页按需再加，scope 名唯一）。 */
export const INBOX_CACHE_SCOPE = "inbox";

export const mobileStore: MobileStore = {
  get: (key) => {
    const raw = Taro.getStorageSync(key);
    if (raw === "" || raw === undefined || raw === null) return null;
    return String(raw);
  },
  set: (key, value) => {
    Taro.setStorageSync(key, value);
  },
  remove: (key) => {
    Taro.removeStorageSync(key);
  },
};

/** 一次轻探测：打 /api/config，只有真抛错才算离线（超时是未知）。 */
export function probe(): Promise<ConnectivityState> {
  return probeConnectivity({
    url: baseUrl() + "/api/config",
    fetchImpl: (url, init) =>
      Taro.request({ url, method: init.method as keyof Taro.request.Method, timeout: 4000 }).then((r) => ({
        status: r.statusCode,
      })),
  });
}

export function readInboxCache<T>(): Promise<CachedRead<T> | null> {
  return readCache<T>(mobileStore, cacheStorageKey(INBOX_CACHE_SCOPE));
}

export function writeInboxCache<T>(data: T): Promise<void> {
  return writeCache(mobileStore, cacheStorageKey(INBOX_CACHE_SCOPE), data);
}

export function readOutbox(): OutboxAction[] {
  return parseOutbox(mobileStore.get(OUTBOX_STORAGE_KEY) as string | null);
}

export function writeOutbox(queue: OutboxAction[]): void {
  mobileStore.set(OUTBOX_STORAGE_KEY, serializeOutbox(queue));
}

/** 对话页的缓存作用域（与待办分开，scope 名唯一）。 */
export function readChatCache(): { lines: ChatLine[]; savedAt: number } | null {
  const raw = mobileStore.get(cacheStorageKey(MOBILE_CHAT_SCOPE));
  return parseTranscript(typeof raw === "string" ? raw : null);
}

export function writeChatCache(lines: ChatLine[], savedAt: number): void {
  mobileStore.set(cacheStorageKey(MOBILE_CHAT_SCOPE), serializeTranscript(lines, savedAt));
}
