// ── bench kernel proxy: FACET ⇒ local zhiyantai kernel ──────────────────────
//
// Kept in a separate module and imported lazily so the read-only face
// (`/bench/status`, `/bench/assets`) stays offline-readable with zero network
// modules in its entry (test/bench-pack-plugin.test.mjs asserts that structure).
//
// FACET owns the user session. This proxy authenticates the FACET request
// (`req.facetUser`, resolved by the plugin host) and stamps the same trusted
// headers zhiyantai's `AUTH_MODE=facet` expects: x-forwarded-email,
// x-forwarded-groups, x-cloud-gateway-secret. The kernel is never exposed with
// anonymous identity through this face.

import http from "node:http";
import https from "node:https";

const PREFIX = "/bench/kernel";
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export function kernelConfig(env = process.env) {
  const url = String(env?.BENCH_KERNEL_URL ?? "").trim().replace(/\/+$/, "");
  const secret = String(
    env?.BENCH_KERNEL_SECRET || env?.FACET_GATEWAY_SECRET || env?.CELL_GATEWAY_SECRET || "",
  ).trim();
  return { url, secret, configured: Boolean(url && secret) };
}

function respondJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function upstreamPath(req) {
  const raw = String(req?.url ?? req?.path ?? "/");
  const queryIndex = raw.indexOf("?");
  const pathname = queryIndex === -1 ? raw : raw.slice(0, queryIndex);
  const query = queryIndex === -1 ? "" : raw.slice(queryIndex);
  let rest = pathname.startsWith(PREFIX) ? pathname.slice(PREFIX.length) : pathname;
  if (!rest) rest = "/";
  if (!rest.startsWith("/")) rest = `/${rest}`;
  return `${rest}${query}`;
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function requestBody(req) {
  // express.json() runs before the plugin middleware, so a JSON body arrives
  // already parsed and the raw stream is drained. Re-serialize that shape;
  // other content types still stream through untouched.
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return Buffer.from(req.body);
    return Buffer.from(JSON.stringify(req.body));
  }
  if (String(req.method ?? "GET").toUpperCase() === "GET" || String(req.method ?? "").toUpperCase() === "HEAD") {
    return null;
  }
  if (req.readableEnded) return null;
  return readRawBody(req);
}

export function buildUpstreamHeaders(req, { secret, body }) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers ?? {})) {
    const name = key.toLowerCase();
    if (HOP_BY_HOP.has(name) || name === "host" || name === "content-length") continue;
    // Never copy client-supplied identity headers: the proxy stamps the
    // authenticated FACET user itself.
    if (name.startsWith("x-forwarded-") || name === "x-cloud-gateway-secret" || name === "x-facet-user") continue;
    if (value !== undefined) headers[name] = value;
  }
  const user = req.facetUser;
  headers["x-forwarded-email"] = String(user.email);
  headers["x-forwarded-groups"] = Array.isArray(user.groups) ? user.groups.join(",") : "";
  if (user.name) headers["x-forwarded-name"] = String(user.name);
  // The loopback, login-less FACET owner (`via: "local"`) is the machine owner;
  // give it the kernel's admin scope as well as hosted admins.
  if (user.isAdmin || user.via === "local") headers["x-forwarded-role-admin"] = "1";
  headers["x-cloud-gateway-secret"] = secret;
  if (body) {
    headers["content-length"] = String(body.length);
    if (!headers["content-type"]) headers["content-type"] = "application/json";
  }
  return headers;
}

export async function proxyKernel(req, res, { env = process.env } = {}) {
  const user = req.facetUser;
  if (!user || !user.email) {
    respondJson(res, 401, { error: "Authentication required" });
    return;
  }
  const cfg = kernelConfig(env);
  if (!cfg.url) {
    respondJson(res, 503, {
      error: "zhiyantai kernel is not configured (set BENCH_KERNEL_URL)",
      code: "KERNEL_NOT_CONFIGURED",
    });
    return;
  }
  if (!cfg.secret) {
    respondJson(res, 503, {
      error: "zhiyantai kernel gateway secret is not configured (BENCH_KERNEL_SECRET / FACET_GATEWAY_SECRET)",
      code: "KERNEL_SECRET_MISSING",
    });
    return;
  }

  let body = null;
  try {
    body = await requestBody(req);
  } catch (err) {
    respondJson(res, 400, { error: `could not read request body: ${err?.message ?? err}` });
    return;
  }

  let target;
  try {
    target = new URL(upstreamPath(req), `${cfg.url}/`);
    if (target.origin !== new URL(cfg.url).origin) throw new Error("resolved outside kernel origin");
  } catch (err) {
    respondJson(res, 503, { error: `invalid BENCH_KERNEL_URL: ${err?.message ?? err}`, code: "KERNEL_URL_INVALID" });
    return;
  }

  const client = target.protocol === "https:" ? https : http;
  const headers = buildUpstreamHeaders(req, { secret: cfg.secret, body });
  const method = String(req.method ?? "GET").toUpperCase();

  await new Promise((resolve) => {
    const upstream = client.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === "https:" ? 443 : 80),
        method,
        path: `${target.pathname}${target.search}`,
        headers,
        timeout: 30000,
      },
      (upRes) => {
        res.statusCode = upRes.statusCode ?? 502;
        for (const [key, value] of Object.entries(upRes.headers)) {
          if (value === undefined) continue;
          if (HOP_BY_HOP.has(key.toLowerCase())) continue;
          res.setHeader(key, value);
        }
        upRes.pipe(res);
        upRes.on("end", resolve);
        upRes.on("error", () => {
          if (!res.headersSent) respondJson(res, 502, { error: "zhiyantai kernel stream failed" });
          else res.destroy();
          resolve();
        });
      },
    );
    upstream.on("timeout", () => upstream.destroy(new Error("upstream timeout")));
    upstream.on("error", (err) => {
      if (!res.headersSent) {
        respondJson(res, 502, {
          error: "zhiyantai kernel unreachable",
          code: "KERNEL_UNREACHABLE",
          detail: String(err?.message ?? err),
        });
      } else if (!res.writableEnded) {
        res.destroy();
      }
      resolve();
    });
    if (body) upstream.write(body);
    upstream.end();
  });
}
