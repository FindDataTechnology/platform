// Client half of the work-mode dispatch contract (openspec:
// split-mobile-chat-and-work-modes 5.1 — the input to facet-mobile-dispatch).
//
// Work mode never executes on the phone: it POSTs the facet control plane's
// /api/facet/mobile/dispatch with the paired app token (kind="app" from the
// device-pairing door), and the control plane casts/starts the fleet. The
// endpoint does not exist yet (facet-mobile-dispatch is the next change), so
// DISPATCH_READY stays false: the client refuses BEFORE touching the network,
// and the UI labels the premise instead of claiming a job was dispatched.
//
// Success is defined by a non-empty fleetId — never by HTTP 200 alone. Error
// statuses are passed through verbatim (not-deployed / pack_missing /
// unauthorized / unreachable), because a fake "dispatched" state is worse than
// an honest refusal.

export const FACET_DISPATCH_PATH = "/api/facet/mobile/dispatch";

// Flipped to true only when facet-mobile-dispatch is built and the app can
// resolve a control-plane base URL. Until then every dispatch call is a
// local, network-free "not-ready".
export const DISPATCH_READY = false;

export type DispatchStatus = "not-deployed" | "pack_missing" | "unauthorized" | "unreachable";
export type DispatchFailureReason =
  | "not-ready"
  | "needs-pairing"
  | "unauthorized"
  | "unreachable"
  | "not-deployed"
  | "pack_missing"
  | "bad-response"
  | "invalid-request"
  | "http";

export type DispatchResult =
  | { ok: true; fleetId: string; streamUrl: string | null }
  | { ok: false; reason: DispatchFailureReason; status?: number };

export interface DispatchPayload {
  packId: string;
  task: string;
  params?: Record<string, unknown>;
  version?: string;
}

export interface DispatchRequest {
  url: string;
  headers: Record<string, string>;
  body: {
    packId: string;
    params: Record<string, unknown>;
    version?: string;
  };
}

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface DispatchClientDeps {
  fetchImpl?: FetchLike;
  /** Control-plane base URL; not the paired instance's baseUrl. */
  baseUrl?: string;
  /** kind="app" pairing token, sent as Bearer, never logged. */
  token?: string | null;
  ready?: boolean;
}

const STATUS_SET = new Set<string>(["not-deployed", "pack_missing", "unauthorized", "unreachable"]);

function isDispatchStatus(value: unknown): value is DispatchStatus {
  return typeof value === "string" && STATUS_SET.has(value);
}

function normalizeBase(baseUrl?: string): string {
  return typeof baseUrl === "string" ? baseUrl.trim().replace(/\/+$/, "") : "";
}

// Pure request builder — the wire contract written into the spec delta. The
// token is only in the Authorization header; the task rides params.task.
export function buildDispatchRequest(input: {
  baseUrl?: string;
  token?: string | null;
  payload: DispatchPayload;
}): DispatchRequest {
  const base = normalizeBase(input.baseUrl);
  const token = typeof input.token === "string" ? input.token.trim() : "";
  const packId = String(input.payload.packId ?? "").trim();
  const task = String(input.payload.task ?? "").trim();
  if (!base) throw new Error("facet control-plane base missing");
  if (!token) throw new Error("dispatch needs a paired app token");
  if (!packId || !task) throw new Error("dispatch needs a pack id and a task");
  return {
    url: `${base}${FACET_DISPATCH_PATH}`,
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${token}`,
    },
    body: {
      packId,
      params: { ...(input.payload.params ?? {}), task },
      ...(input.payload.version ? { version: input.payload.version } : {}),
    },
  };
}

export function dispatchFailMessageKey(reason: DispatchFailureReason): string {
  switch (reason) {
    case "not-ready":
      return "dispatch.result.notReady";
    case "needs-pairing":
      return "dispatch.result.needsPairing";
    case "unauthorized":
      return "dispatch.result.unauthorized";
    case "unreachable":
      return "dispatch.result.unreachable";
    case "not-deployed":
      return "dispatch.result.notDeployed";
    case "pack_missing":
      return "dispatch.result.packMissing";
    case "bad-response":
      return "dispatch.result.badResponse";
    case "invalid-request":
      return "dispatch.result.invalidRequest";
    case "http":
      return "dispatch.result.http";
  }
}

export function createDispatchClient(deps: DispatchClientDeps) {
  const ready = deps.ready === true;

  return {
    ready,

    async dispatch(payload: DispatchPayload): Promise<DispatchResult> {
      const token = typeof deps.token === "string" ? deps.token.trim() : "";
      // Honest gates first: no network call when the premise is absent.
      if (!token) return { ok: false, reason: "needs-pairing" };
      if (!ready) return { ok: false, reason: "not-ready" };
      if (!deps.fetchImpl) return { ok: false, reason: "unreachable" };

      let request: DispatchRequest;
      try {
        request = buildDispatchRequest({ baseUrl: deps.baseUrl, token, payload });
      } catch {
        return { ok: false, reason: "invalid-request" };
      }

      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await deps.fetchImpl(request.url, {
          method: "POST",
          headers: request.headers,
          body: JSON.stringify(request.body),
        });
      } catch {
        return { ok: false, reason: "unreachable" };
      }

      let body: {
        fleetId?: unknown;
        streamUrl?: unknown;
        reason?: unknown;
        code?: unknown;
      } | null = null;
      try {
        body = (await res.json()) as {
          fleetId?: unknown;
          streamUrl?: unknown;
          reason?: unknown;
          code?: unknown;
        };
      } catch {
        body = null;
      }

      if (res.status === 401 || res.status === 403) {
        return { ok: false, reason: "unauthorized", status: res.status };
      }

      if (!res.ok) {
        const passThrough = [body?.reason, body?.code].find(isDispatchStatus);
        if (passThrough) return { ok: false, reason: passThrough, status: res.status };
        return { ok: false, reason: "http", status: res.status };
      }

      // HTTP 200 without a fleetId is NOT a dispatch — report the bad shape.
      if (typeof body?.fleetId === "string" && body.fleetId.trim()) {
        return {
          ok: true,
          fleetId: body.fleetId.trim(),
          streamUrl: typeof body.streamUrl === "string" && body.streamUrl ? body.streamUrl : null,
        };
      }
      return { ok: false, reason: "bad-response", status: res.status };
    },
  };
}
