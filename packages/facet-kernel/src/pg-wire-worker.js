// ── pg-wire-worker: worker-thread end of the zero-dependency Postgres client ─
//
// `work-store.js` keeps a SYNCHRONOUS interface (every backend method is a
// plain function returning a value), while a shared PG ledger needs network
// I/O. The main thread blocks on a SharedArrayBuffer + Atomics handshake
// (see pg-wire.js); this worker owns the socket and speaks v3 protocol
// (startup + authentication + extended query, text format).
//
// No third-party package: node:net + node:crypto only (the kernel's D4 rule —
// "the kernel never imports a third-party package" — applies to this file too).
//
// Wire shape (8 int32 control slots followed by one shared byte buffer):
//   ctrl[0] state: 0 idle/init, 1 request ready, 2 response ready
//   ctrl[1] length of the payload currently in the shared buffer
//   ctrl[2] alive: 1 while this worker can still answer, 0 once it exited
//
// Requests are JSON:  {op:"query", sql, params} | {op:"exec", sql} | {op:"close"}
// Responses are JSON: {ok:true, result} | {ok:false, error:{message, code}}
//
// A socket-level failure (server reaped the backend, tailnet path dropped,
// ECONNRESET/EPIPE) is reported as code PG_CONNECTION, never as the raw errno:
// callers reopen on that code, and an errno leaking through as an unknown code
// used to escape as an unhandled ECONNRESET (found by killing the backend on
// purpose, 2026-12-31).

import net from "node:net";
import crypto from "node:crypto";
import { workerData } from "node:worker_threads";

const { config, sab } = workerData;
const ctrl = new Int32Array(sab, 0, 8);
const data = new Uint8Array(sab, 32);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const STATE_REQUEST = 1;
const STATE_RESPONSE = 2;

const CONNECTION_ERRNOS = new Set(["ECONNRESET", "EPIPE", "ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN"]);

/** One shape for every failure out of this worker: server SQLSTATE stays as-is,
 *  anything that means "the wire died" becomes PG_CONNECTION. */
function wireError(err) {
  const raw = err?.code ? String(err.code) : null;
  const lost = !raw
    || CONNECTION_ERRNOS.has(raw)
    || /connection closed|socket hang up/i.test(err?.message || "");
  return {
    message: err?.message || String(err),
    code: lost ? "PG_CONNECTION" : raw,
    ...(err?.fatal ? { fatal: true } : {}),
  };
}

function reply(message) {
  const bytes = encoder.encode(JSON.stringify(message));
  data.set(bytes, 0);
  Atomics.store(ctrl, 1, bytes.length);
  Atomics.store(ctrl, 0, STATE_RESPONSE);
  Atomics.notify(ctrl, 0);
}

function frame(type, payload) {
  const out = Buffer.allocUnsafe(5 + payload.length);
  out[0] = type.charCodeAt(0);
  out.writeInt32BE(payload.length + 4, 1);
  payload.copy(out, 5);
  return out;
}

function cstring(value) {
  return Buffer.from(`${value}\0`, "utf8");
}

function parseError(payload) {
  const fields = {};
  let i = 0;
  while (i < payload.length) {
    const type = String.fromCharCode(payload[i]);
    if (type === "\0") break;
    let end = payload.indexOf(0, i + 1);
    if (end < 0) end = payload.length;
    fields[type] = payload.subarray(i + 1, end).toString("utf8");
    i = end + 1;
  }
  const err = new Error(`${fields.S ?? "ERROR"} ${fields.C ?? ""}: ${fields.M ?? "postgres error"}`.replace(/\s+/g, " ").trim());
  err.code = fields.C ?? null;
  err.severity = fields.S ?? null;
  return err;
}

// One ordered message stream over the socket (type byte + int32 length + payload).
function createStream(socket) {
  let buffer = Buffer.alloc(0);
  const queue = [];
  let failure = null;
  let closed = false;
  let wake = null;

  const pump = () => {
    while (buffer.length >= 5) {
      const len = buffer.readInt32BE(1);
      if (buffer.length < 1 + len) break;
      queue.push({ type: String.fromCharCode(buffer[0]), payload: buffer.subarray(5, 1 + len) });
      buffer = buffer.subarray(1 + len);
    }
    if (wake) { const resolve = wake; wake = null; resolve(); }
  };
  socket.on("data", (chunk) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    pump();
  });
  socket.on("error", (err) => {
    failure = err;
    if (wake) { const resolve = wake; wake = null; resolve(); }
  });
  socket.on("close", () => {
    closed = true;
    if (wake) { const resolve = wake; wake = null; resolve(); }
  });

  return {
    async next() {
      for (;;) {
        if (queue.length) return queue.shift();
        if (failure) throw failure;
        if (closed) {
          const gone = new Error("pg connection closed");
          gone.code = "PG_CONNECTION";
          throw gone;
        }
        await new Promise((resolve) => { wake = resolve; });
      }
    },
  };
}

function scramAttributes(text) {
  const attrs = {};
  for (const part of text.split(",")) {
    const eq = part.indexOf("=");
    if (eq > 0) attrs[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return attrs;
}

// Startup + authentication until ReadyForQuery. Supports trust, cleartext,
// MD5 and SCRAM-SHA-256 (the three password methods PG 17 offers by default).
async function authenticate(socket, stream) {
  let scram = null;
  for (;;) {
    const { type, payload } = await stream.next();
    if (type === "E") throw parseError(payload);
    if (type === "Z") return;
    if (type !== "R") continue; // S/K/N/A and notices are ignored
    const code = payload.readInt32BE(0);
    if (code === 0) continue; // AuthenticationOk
    if (code === 3) { // cleartext
      socket.write(frame("p", cstring(config.password)));
      continue;
    }
    if (code === 5) { // md5
      const salt = payload.subarray(4, 8);
      const inner = crypto.createHash("md5").update(config.password + config.user).digest("hex");
      const outer = crypto.createHash("md5").update(Buffer.concat([Buffer.from(inner, "utf8"), salt])).digest("hex");
      socket.write(frame("p", cstring(`md5${outer}`)));
      continue;
    }
    if (code === 10) { // SASL initial
      const mechanisms = payload.subarray(4).toString("utf8").split("\0").filter(Boolean);
      if (!mechanisms.includes("SCRAM-SHA-256")) {
        throw new Error(`pg server offers no SCRAM-SHA-256 (offered: ${mechanisms.join(", ") || "none"})`);
      }
      const nonce = crypto.randomBytes(18).toString("base64");
      const clientFirstBare = `n=,r=${nonce}`;
      scram = { clientFirstBare };
      const mechanism = Buffer.from("SCRAM-SHA-256\0", "utf8");
      const body = Buffer.from(`n,,${clientFirstBare}`, "utf8");
      const length = Buffer.alloc(4);
      length.writeInt32BE(body.length, 0);
      socket.write(frame("p", Buffer.concat([mechanism, length, body])));
      continue;
    }
    if (code === 11) { // SASL continue: server-first-message
      if (!scram) throw new Error("pg SASLContinue before SASLInitialResponse");
      const serverFirst = payload.subarray(4).toString("utf8");
      const attrs = scramAttributes(serverFirst);
      const salted = crypto.pbkdf2Sync(
        Buffer.from(config.password, "utf8"),
        Buffer.from(attrs.s ?? "", "base64"),
        Number(attrs.i ?? 4096),
        32,
        "sha256",
      );
      const clientKey = crypto.createHmac("sha256", salted).update("Client Key").digest();
      const storedKey = crypto.createHash("sha256").update(clientKey).digest();
      const channel = Buffer.from("n,,", "utf8").toString("base64");
      const withoutProof = `c=${channel},r=${attrs.r ?? ""}`;
      const authMessage = `${scram.clientFirstBare},${serverFirst},${withoutProof}`;
      const signature = crypto.createHmac("sha256", storedKey).update(authMessage).digest();
      const proof = Buffer.alloc(clientKey.length);
      for (let i = 0; i < clientKey.length; i += 1) proof[i] = clientKey[i] ^ signature[i];
      socket.write(frame("p", Buffer.from(`${withoutProof},p=${proof.toString("base64")}`, "utf8")));
      const serverKey = crypto.createHmac("sha256", salted).update("Server Key").digest();
      scram.serverSignature = crypto.createHmac("sha256", serverKey).update(authMessage).digest("base64");
      continue;
    }
    if (code === 12) { // SASL final: server signature
      const text = payload.subarray(4).toString("utf8");
      const match = text.split(",").map((part) => part.split("=")).find(([key]) => key === "v");
      const value = match ? match.slice(1).join("=") : null;
      if (scram?.serverSignature && value !== scram.serverSignature) {
        throw new Error("pg SCRAM server signature mismatch");
      }
      continue;
    }
    throw new Error(`unsupported pg authentication method (code ${code})`);
  }
}

function parseRowDescription(payload) {
  const count = payload.readInt16BE(0);
  let offset = 2;
  const names = [];
  for (let i = 0; i < count; i += 1) {
    const end = payload.indexOf(0, offset);
    names.push(payload.subarray(offset, end).toString("utf8"));
    offset = end + 1 + 18; // tableOid 4 + attnum 2 + typeOid 4 + typlen 2 + typmod 4 + format 2
  }
  return names;
}

function parseDataRow(payload, names) {
  const count = payload.readInt16BE(0);
  let offset = 2;
  const row = {};
  for (let i = 0; i < count; i += 1) {
    const len = payload.readInt32BE(offset);
    offset += 4;
    if (len < 0) {
      row[names[i] ?? String(i)] = null;
      continue;
    }
    row[names[i] ?? String(i)] = payload.subarray(offset, offset + len).toString("utf8");
    offset += len;
  }
  return row;
}

function createClient(socket, stream) {
  async function query(sql, params = []) {
    const messages = [];
    const parse = Buffer.concat([Buffer.from([0]), Buffer.from(`${sql}\0`, "utf8"), Buffer.from([0, 0])]);
    messages.push(frame("P", parse));
    const bind = [Buffer.from([0]), Buffer.from([0]), Buffer.from([0, 0])];
    const count = Buffer.alloc(2);
    count.writeInt16BE(params.length, 0);
    bind.push(count);
    for (const value of params) {
      if (value === null || value === undefined) {
        const empty = Buffer.alloc(4);
        empty.writeInt32BE(-1, 0);
        bind.push(empty);
        continue;
      }
      const bytes = Buffer.from(String(value), "utf8");
      const length = Buffer.alloc(4);
      length.writeInt32BE(bytes.length, 0);
      bind.push(length, bytes);
    }
    bind.push(Buffer.from([0, 0])); // all result columns in text format
    messages.push(frame("B", Buffer.concat(bind)));
    messages.push(frame("D", Buffer.from("P\0", "utf8")));
    const execute = Buffer.alloc(5); // portal "" + max rows 0 (unlimited)
    execute[0] = 0;
    execute.writeInt32BE(0, 1);
    messages.push(frame("E", execute));
    messages.push(frame("S", Buffer.alloc(0)));
    socket.write(Buffer.concat(messages));

    let names = [];
    const rows = [];
    let command = null;
    let failure = null;
    for (;;) {
      const { type, payload } = await stream.next();
      if (type === "T") names = parseRowDescription(payload);
      else if (type === "D") rows.push(parseDataRow(payload, names));
      else if (type === "C") command = payload.subarray(0, payload.length - 1).toString("utf8");
      else if (type === "E") failure = parseError(payload);
      else if (type === "Z") {
        if (failure) throw failure;
        return { rows, fields: names, rowCount: rows.length, command };
      }
    }
  }

  // Simple query: DDL (possibly several statements) and anything without params.
  async function exec(sql) {
    socket.write(frame("Q", cstring(sql)));
    let failure = null;
    for (;;) {
      const { type, payload } = await stream.next();
      if (type === "E") failure = parseError(payload);
      else if (type === "Z") {
        if (failure) throw failure;
        return null;
      }
    }
  }

  return { query, exec };
}

function connectSocket({ host, port, connectTimeoutMs }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.setNoDelay(true);
    const timer = setTimeout(() => socket.destroy(new Error(`pg connect timeout after ${connectTimeoutMs}ms (${host}:${port})`)), connectTimeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.removeListener("error", reject);
      resolve(socket);
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  const socket = await connectSocket(config);
  const stream = createStream(socket);

  const params = [["user", config.user], ["database", config.database], ["client_encoding", "UTF8"]];
  if (config.applicationName) params.push(["application_name", config.applicationName]);
  const parts = [Buffer.from([0, 3, 0, 0])]; // protocol 3.0
  for (const [key, value] of params) parts.push(Buffer.from(`${key}\0${value}\0`, "utf8"));
  parts.push(Buffer.from([0]));
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(4);
  head.writeInt32BE(body.length + 4, 0);
  socket.write(Buffer.concat([head, body]));

  await authenticate(socket, stream);
  const client = createClient(socket, stream);
  reply({ ok: true, result: null }); // handshake done: unblock the opening thread

  for (;;) {
    let state = Atomics.load(ctrl, 0);
    while (state !== STATE_REQUEST) {
      Atomics.wait(ctrl, 0, state);
      state = Atomics.load(ctrl, 0);
    }
    const length = Atomics.load(ctrl, 1);
    const request = JSON.parse(decoder.decode(data.subarray(0, length)));
    try {
      if (request.op === "query") {
        reply({ ok: true, result: await client.query(request.sql, request.params ?? []) });
      } else if (request.op === "exec") {
        reply({ ok: true, result: await client.exec(request.sql) });
      } else if (request.op === "close") {
        socket.end();
        reply({ ok: true, result: null });
        return;
      } else {
        reply({ ok: false, error: { message: `unknown pg-wire op '${request.op}'` } });
      }
    } catch (err) {
      reply({ ok: false, error: wireError(err) });
    }
  }
}

try {
  await main();
} catch (err) {
  reply({ ok: false, error: { ...wireError(err), fatal: true } });
} finally {
  // Main thread learns the worker is gone even while it is blocked in Atomics.wait.
  Atomics.store(ctrl, 2, 0);
  Atomics.notify(ctrl, 0);
}