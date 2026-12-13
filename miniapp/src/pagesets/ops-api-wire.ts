// 餐饮运营台 / 农业录入台的 REST 接线（页面代码，不上传小程序）。
// 走底座 http（与 chat/cron 同一条鉴权/401-retry 管线），身份头由 identity-wire 求值。

import { http } from "@platform/core";
import { ErpApiError, parseErpEnvelope } from "./erp-api.ts";
import { type PagesetKey } from "./types.ts";
import { surfaceHeaders } from "./identity-wire.ts";

type Json = Record<string, unknown>;

async function call<T = Json>(
  prefix: string,
  key: PagesetKey,
  path: string,
  init?: { method?: string; body?: unknown; query?: Record<string, string | number | undefined> },
): Promise<T> {
  const q = init?.query
    ? "?" + Object.entries(init.query)
        .filter(([, v]) => v !== undefined && v !== "")
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join("&")
    : "";
  const res = await http(prefix + path + q, {
    method: init?.method ?? (init?.body !== undefined ? "POST" : "GET"),
    headers: { "Content-Type": "application/json", ...surfaceHeaders(key) },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  } as never);
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    throw new ErpApiError({ code: "BAD_ENVELOPE", message: "响应非 JSON" }, res.status);
  }
  const body = parseErpEnvelope(payload, res.status) as { data?: T };
  return (body.data ?? body) as T;
}

const AGRI = "/erp/agriculture/v1";
const REST = "/erp/restaurant/v1";
const AGRI_KEY: PagesetKey = "agriculture.entry";
const REST_KEY: PagesetKey = "restaurant.ops";

export const agriApi = {
  masters: (kind: string) => call<Json[]>(AGRI, AGRI_KEY, `/master/${kind}`),
  createMaster: (kind: string, body: Json) =>
    call(AGRI, AGRI_KEY, `/master/${kind}`, { body }),
  operations: (q: Json = {}) =>
    call<Json[]>(AGRI, AGRI_KEY, "/operations", { query: q as never }),
  createOperation: (body: Json) => call(AGRI, AGRI_KEY, "/operations", { body }),
  batches: () => call<Json[]>(AGRI, AGRI_KEY, "/batches"),
  createBatch: (body: Json) => call(AGRI, AGRI_KEY, "/batches", { body }),
  history: (ref: string) => call(AGRI, AGRI_KEY, `/operations/${encodeURIComponent(ref)}/history`),
};

export const restApi = {
  createRecipe: (body: Json) => call(REST, REST_KEY, "/recipes", { body }),
  workOrder: (body: Json) => call(REST, REST_KEY, "/work-orders", { body }),
  shifts: (store: string) => call<Json[]>(REST, REST_KEY, "/labor/shifts", { query: { store } }),
  createShift: (body: Json) => call(REST, REST_KEY, "/labor/shifts", { body }),
  roster: (store: string) => call<Json[]>(REST, REST_KEY, "/labor/roster", { query: { store } }),
  assign: (body: Json) => call(REST, REST_KEY, "/labor/roster", { body }),
  hours: (store: string, from: string, to: string) =>
    call(REST, REST_KEY, "/labor/hours", { query: { store, from, to } }),
  members: () => call<Json[]>(REST, REST_KEY, "/members"),
  createMember: (body: Json) => call(REST, REST_KEY, "/members", { body }),
  storedValue: (ref: string, body: Json) =>
    call(REST, REST_KEY, `/members/${encodeURIComponent(ref)}/stored-value`, { body }),
  points: (ref: string, body: Json) =>
    call(REST, REST_KEY, `/members/${encodeURIComponent(ref)}/points`, { body }),
};
