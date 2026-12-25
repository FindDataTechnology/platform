// The one place that bridges @platform/core into React Native. Nothing else
// may import core directly (design D3): pages consume the store and the hooks
// exposed here, so a future shell (web/other) only rewrites this file.
//
// core is deliberately transport-agnostic: configureHttp takes a transport,
// WsClient takes a socket factory. RN's WebSocket plugs in unchanged — the
// pairing token rides the Authorization header via tokenProvider, refreshed by
// the silent challenge exchange.
//
// FormData uploads go through RN's XMLHttpRequest, NOT global fetch: Expo SDK
// installs expo/fetch as the global fetch, and its convertFormDataAsync only
// understands Blob/bytes parts. An RN `{uri,name,type}` file descriptor (the
// only shape that streams a picked file on device) throws "Unsupported
// FormDataPart implementation" there. XHR hands the descriptor to RN's native
// networking, which streams the file from its URI.

import { configureHttp, type HttpResponse } from "@platform/core";
import { retryOnceAfter401, type RefreshResult } from "./auth-retry";

let wired = false;

export interface PlatformWireOptions {
  baseUrl: string;
  // Minted Authorization header value (or null for anonymous phases like the
  // pre-pairing capability probe).
  authProvider: () => string | null;
  // Silent re-exchange behind a 401; omitted by anonymous transports.
  refresh?: () => Promise<RefreshResult>;
}

// Idempotent: re-wiring on instance switch re-points http at the new base.
export function wireCore({ baseUrl, authProvider, refresh }: PlatformWireOptions): void {
  configureHttp({
    baseUrl,
    headers: () => {
      const auth = authProvider();
      const headers: Record<string, string> = {};
      if (auth) headers.authorization = auth;
      return headers;
    },
    transport: async (path, init) => {
      // Rebuild the Authorization per attempt: core froze init.headers before
      // calling us, so replaying with init.headers would resend the expired
      // token after the refresh.
      const send = (auth: string | null) => {
        const headers = { ...(init?.headers ?? {}) };
        if (auth) headers.authorization = auth;
        else delete headers.authorization;
        if (init?.body instanceof FormData) {
          return xhrMultipart(path, init.method ?? "POST", headers, init.body);
        }
        return fetch(path, { ...init, headers });
      };
      const res = refresh
        ? await retryOnceAfter401(send, refresh, authProvider)
        : await send(authProvider());
      return {
        ok: res.ok,
        status: res.status,
        statusText: res.statusText,
        json: () => res.json(),
      };
    },
  });
  wired = true;
}

export function coreWired(): boolean {
  return wired;
}

// Minimal HttpResponse over RN XHR. Used only for FormData bodies, so a picked
// file streams from its URI instead of being rejected by expo/fetch's
// Blob-only FormData walker.
function xhrMultipart(
  url: string,
  method: string,
  headers: Record<string, string>,
  body: FormData,
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
    xhr.onload = () => {
      const text = xhr.responseText ?? "";
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        status: xhr.status,
        statusText: xhr.statusText ?? "",
        json: async () => {
          try {
            return text ? JSON.parse(text) : null;
          } catch {
            return null;
          }
        },
      });
    };
    xhr.onerror = () => reject(new Error("Network request failed"));
    xhr.send(body);
  });
}
