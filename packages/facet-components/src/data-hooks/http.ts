/**
 * The only place this package touches `fetch`.
 *
 * Two rules keep it honest: a non-2xx response becomes an `HttpError` carrying
 * status *and* body (so a 409 conflict can be shown verbatim), and list payload
 * shapes are normalised once here instead of in every page. `fetch` is a
 * parameter so tests never open a socket.
 */

export class HttpError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, message?: string) {
    super(message ?? `HTTP ${status}`);
    this.name = "HttpError";
    this.status = status;
    this.body = body;
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/** JSON in, JSON (or text) out. `204` resolves with `undefined`. */
export async function requestJson(
  url: string,
  options: RequestOptions = {},
  fetchImpl: typeof fetch = fetch
): Promise<unknown> {
  const { method = "GET", body, headers = {}, signal } = options;
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const init: RequestInit = {
    method,
    signal,
    headers: {
      Accept: "application/json",
      ...(isForm || body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: isForm ? (body as FormData) : JSON.stringify(body) }),
  };

  const response = await fetchImpl(url, init);
  const text = await response.text();
  const payload = text === "" ? undefined : safeJson(text);

  if (!response.ok) {
    throw new HttpError(response.status, payload, messageOf(payload) ?? `HTTP ${response.status}`);
  }
  return payload;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function messageOf(payload: unknown): string | undefined {
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of ["message", "error", "detail", "reason"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value;
    }
  }
  return undefined;
}

export interface TablePayload<T> {
  rows: T[];
  total: number;
}

/**
 * Accepts `T[]`, `{items|rows|data|list|records: T[], total|count|totalCount}`
 * or anything else (→ empty). One normaliser beats five ad-hoc parsers.
 */
export function normalizeTablePayload<T>(raw: unknown): TablePayload<T> {
  if (Array.isArray(raw)) return { rows: raw as T[], total: raw.length };
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    for (const field of ["items", "rows", "data", "list", "records"] as const) {
      const value = record[field];
      if (Array.isArray(value)) {
        const rows = value as T[];
        const total = Number(record.total ?? record.count ?? record.totalCount ?? rows.length);
        return { rows, total: Number.isFinite(total) && total >= 0 ? total : rows.length };
      }
    }
  }
  return { rows: [], total: 0 };
}

/** Join a base endpoint with an id path without doubling slashes. */
export function itemUrl(endpoint: string, id: string): string {
  return `${endpoint.replace(/\/+$/, "")}/${encodeURIComponent(id)}`;
}

export function isHttpError(error: unknown): error is HttpError {
  return error instanceof HttpError;
}
