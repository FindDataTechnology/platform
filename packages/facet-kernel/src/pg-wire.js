// ── pg-wire: zero-dependency synchronous Postgres client ────────────────────
//
// The work store's contract is synchronous (putTask/getTask/acquireLease/...),
// and the kernel is published without third-party dependencies. This module
// pairs with pg-wire-worker.js: the worker owns the v3 protocol connection,
// the calling thread blocks on SharedArrayBuffer + Atomics until the response
// is written back. One client = one connection = one worker thread; created
// only when a postgres store is actually opened (importing this module has no
// side effects: no thread, no socket, no timer).

import { Worker } from "node:worker_threads";

const CONTROL_BYTES = 32; // 8 int32 slots
const DATA_BYTES = 16 << 20; // 16 MiB shared JSON buffer (one direction at a time)
const STATE_IDLE = 0;
const STATE_REQUEST = 1;
const STATE_RESPONSE = 2;

export function pgWireError(code, message, details = {}) {
  return Object.assign(new Error(message), { code, details });
}

function decodePart(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

/**
 * Parse a postgres:// URL into connection parameters.
 * Accepted: postgres://user:pass@host:port/db?application_name=x&schema=y
 */
export function parsePgUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw pgWireError("PG_URL_INVALID", `not a postgres connection URL: ${String(raw ?? "").slice(0, 40)}`);
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) {
    throw pgWireError("PG_URL_INVALID", `expected a postgres:// URL, got '${url.protocol}'`);
  }
  const host = url.hostname || "127.0.0.1";
  const port = url.port ? Number(url.port) : 5432;
  const user = decodePart(url.username || "");
  const password = decodePart(url.password || "");
  const database = decodePart(url.pathname.replace(/^\/+/, ""));
  if (!user) throw pgWireError("PG_URL_INVALID", "postgres URL needs a user (postgres://user@host:port/db)");
  if (!database) throw pgWireError("PG_URL_INVALID", "postgres URL needs a database name (postgres://user@host:port/db)");
  return {
    host,
    port,
    user,
    password,
    database,
    applicationName: url.searchParams.get("application_name") || "facet-work",
    schema: url.searchParams.get("schema") || null,
  };
}

/** Redact the password so a store path can be logged or shown. */
export function redactPgUrl(raw) {
  try {
    const url = new URL(String(raw));
    if (url.password) url.password = "***";
    return url.toString();
  } catch {
    return "postgres://<unparseable>";
  }
}

/**
 * Open a synchronous PG client. Throws PG_UNAVAILABLE when the server cannot
 * be reached or rejects authentication.
 */
export function createSyncPgClient(url, { timeoutMs = 30_000, connectTimeoutMs = 20_000 } = {}) {
  const config = { ...parsePgUrl(url), connectTimeoutMs };
  const sab = new SharedArrayBuffer(CONTROL_BYTES + DATA_BYTES);
  const ctrl = new Int32Array(sab, 0, 8);
  const data = new Uint8Array(sab, CONTROL_BYTES);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  Atomics.store(ctrl, 0, STATE_IDLE);
  Atomics.store(ctrl, 2, 1); // alive

  const worker = new Worker(new URL("./pg-wire-worker.js", import.meta.url), { workerData: { config, sab } });
  worker.unref();
  // A worker 'error' event with no listener would crash the host process; the
  // shared buffer's alive flag is the channel the blocked thread observes.
  worker.on("error", () => {});

  let closed = false;

  function failClosed(message) {
    if (closed) return;
    closed = true;
    Atomics.store(ctrl, 2, 0);
    try { worker.terminate(); } catch { /* already gone */ }
    throw pgWireError("PG_CONNECTION", message);
  }

  function decodeResponse() {
    const length = Atomics.load(ctrl, 1);
    const text = decoder.decode(data.subarray(0, length));
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      failClosed("pg-wire worker wrote an unreadable response");
    }
    if (!message.ok) {
      const error = message.error ?? {};
      const code = error.fatal ? "PG_UNAVAILABLE" : (error.code || "PG_ERROR");
      throw pgWireError(code, error.message || "postgres error", { pgCode: error.code ?? null });
    }
    return message.result;
  }

  function receive(expectState, timeout, what) {
    const deadline = Date.now() + timeout;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        closed = true;
        try { worker.terminate(); } catch { /* already gone */ }
        throw pgWireError("PG_TIMEOUT", `postgres ${what} timed out after ${timeout}ms`);
      }
      Atomics.wait(ctrl, 0, expectState, remaining);
      if (Atomics.load(ctrl, 0) === STATE_RESPONSE) return decodeResponse();
      if (Atomics.load(ctrl, 2) === 0) {
        closed = true;
        throw pgWireError("PG_CONNECTION", `pg connection closed during ${what}`);
      }
    }
  }

  // Handshake: the worker replies once connected + authenticated (or with the
  // connect/auth error as a fatal response).
  receive(STATE_IDLE, connectTimeoutMs, "connect");

  function request(payload, timeout = timeoutMs) {
    // `closed_before_send` is the safe-to-retry case: the request never reached
    // the socket, so a caller that reopens may replay it without ambiguity. A
    // failure after send (closed during / timeout) is deliberately NOT marked
    // this way: the statement may have committed.
    if (closed) throw pgWireError("PG_CONNECTION", "pg connection is closed", { reason: "closed_before_send" });
    const bytes = encoder.encode(JSON.stringify(payload));
    if (bytes.length > DATA_BYTES) {
      throw pgWireError("PG_MESSAGE_TOO_LARGE", `request is ${bytes.length} bytes (max ${DATA_BYTES})`);
    }
    data.set(bytes, 0);
    Atomics.store(ctrl, 1, bytes.length);
    Atomics.store(ctrl, 0, STATE_REQUEST);
    Atomics.notify(ctrl, 0);
    return receive(STATE_REQUEST, timeout, payload.op);
  }

  return {
    /** true once the underlying connection/worker is gone (needs reopening). */
    isClosed() {
      return closed || Atomics.load(ctrl, 2) === 0;
    },
    query(sql, params = []) {
      return request({ op: "query", sql, params }, timeoutMs);
    },
    exec(sql) {
      return request({ op: "exec", sql }, timeoutMs);
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        const bytes = encoder.encode(JSON.stringify({ op: "close" }));
        data.set(bytes, 0);
        Atomics.store(ctrl, 1, bytes.length);
        Atomics.store(ctrl, 0, STATE_REQUEST);
        Atomics.notify(ctrl, 0);
        Atomics.wait(ctrl, 0, STATE_REQUEST, 500);
      } catch { /* best effort */ }
      try { worker.terminate(); } catch { /* already gone */ }
    },
  };
}