#!/usr/bin/env node
// Minimal SPA static server for the mobile gates (CI + local).
//
// The gates need a real HTTP origin serving the built `web/dist`: `file://`
// breaks module loading and the router needs the index.html fallback for any
// deep link. Ten lines of node:http instead of a dev server dependency keeps CI
// install steps small and the measured bytes honest (no dev transforms).
//
// The window gate must judge a page the USER would see, not an error card: a
// static-only origin turns every /api/* call into an index.html 200, so the SPA
// renders "无法加载认证状态" on every route and a green gate means nothing.
// `--api` proxies /api/* (and socket.io) to a live backend while this process
// still serves the freshly built assets — that is how the audit gets real data
// from the previous build's server without rebuilding a release.
//
// usage: node scripts/serve-spa-static.mjs --root web/dist --port 4180 \
//          --api http://127.0.0.1:3155
import http from "node:http";
import net from "node:net";
import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

function parseArgs(argv) {
  const out = { root: "web/dist", port: 4173, api: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--root") out.root = argv[++i];
    else if (a === "--port") out.port = Number(argv[++i]);
    else if (a === "--api") out.api = argv[++i];
  }
  return out;
}

const { root, port, api } = parseArgs(process.argv.slice(2));
const rootAbs = path.resolve(root);
if (!existsSync(path.join(rootAbs, "index.html"))) {
  console.error(`[serve-spa-static] ${rootAbs}/index.html 不存在：先构建 web`);
  process.exit(2);
}

// `/api/config` reports the deployment's own address in `tideBoardUrl` (the
// TIDE_BOARD_URL the instance was started with). Through this proxy the page
// lives on the proxy's origin, so a loopback value ("http://127.0.0.1:3155")
// would send the browser to a DIFFERENT port than the one serving the page:
// a cross-origin call that the viewport gate's external block aborts (the gate
// then screenshotted "读取 tide 台账失败" and still said pass — round 20).
// Rewrite loopback URLs to this proxy's origin: same-origin, like production.
function rewriteConfigForProxy(bodyBuf) {
  try {
    const json = JSON.parse(bodyBuf.toString("utf8"));
    const raw = typeof json?.tideBoardUrl === "string" ? json.tideBoardUrl.trim() : "";
    if (!raw) return bodyBuf;
    const parsed = new URL(raw);
    if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(parsed.hostname)) return bodyBuf;
    json.tideBoardUrl = `http://127.0.0.1:${port}`;
    return Buffer.from(JSON.stringify(json), "utf8");
  } catch {
    return bodyBuf;
  }
}

function proxyToApi(req, res) {
  const target = new URL(req.url ?? "/", api);
  const isConfig = target.pathname === "/api/config";
  const upstream = http.request(
    {
      hostname: target.hostname,
      port: target.port || 80,
      path: `${target.pathname}${target.search}`,
      method: req.method,
      headers: { ...req.headers, host: target.host },
    },
    (up) => {
      if (!isConfig || up.statusCode !== 200) {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
        return;
      }
      const chunks = [];
      up.on("data", (c) => chunks.push(c));
      up.on("end", () => {
        const bodyBuf = rewriteConfigForProxy(Buffer.concat(chunks));
        const headers = { ...up.headers };
        delete headers["content-length"];
        delete headers.etag;
        res.writeHead(up.statusCode ?? 502, { ...headers, "content-length": String(bodyBuf.length) });
        res.end(bodyBuf);
      });
    },
  );
  // A browser that navigates away mid-request resets its socket; without
  // these guards that ECONNRESET becomes an unhandled 'error' event and kills
  // the whole proxy (the 11-route gate then audits blank pages). Real CI
  // crash observed 2026-12-31 during the api-backed lane.
  res.on("error", () => upstream.destroy());
  res.on("close", () => {
    if (!res.writableEnded) upstream.destroy();
  });
  upstream.on("error", (err) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "api-proxy-failed", detail: String(err?.message ?? err) }));
  });
  req.pipe(upstream);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  // /api/* never falls back to index.html: a 200 HTML body for a JSON call is
  // what produced the "Unexpected token '<'" wall on every mobile route.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/socket.io")) {
    if (api) return proxyToApi(req, res);
    res.writeHead(503, { "content-type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ error: "api-not-served-by-static-gate" }));
  }
  let file = path.join(rootAbs, decodeURIComponent(url.pathname));
  if (!file.startsWith(rootAbs)) {
    res.writeHead(403).end("forbidden");
    return;
  }
  if (!existsSync(file) || statSync(file).isDirectory()) {
    const candidate = file.endsWith("/") ? path.join(file, "index.html") : `${file}.html`;
    file = existsSync(candidate) ? candidate : path.join(rootAbs, "index.html");
  }
  const type = MIME[path.extname(file)] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
  const stream = createReadStream(file);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
});

// WebSocket upgrades (socket.io) must reach the API too, or the chat shell
// reports a dead socket and every page logs a failed upgrade.
if (api) {
  const target = new URL(api);
  server.on("upgrade", (req, socket, head) => {
    const upstream = net.connect(Number(target.port || 80), target.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (const [k, v] of Object.entries(req.headers)) {
        if (k.toLowerCase() === "host") lines.push(`host: ${target.host}`);
        else lines.push(`${k}: ${Array.isArray(v) ? v.join(", ") : v}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    // Both ends of an upgrade are raw sockets: when the tab navigates away the
    // browser resets its side (ECONNRESET), and an unhandled 'error' on either
    // socket takes the whole proxy process down. Tear both ends down together.
    const teardown = () => {
      socket.destroy();
      upstream.destroy();
    };
    socket.on("error", teardown);
    upstream.on("error", teardown);
    socket.on("close", () => upstream.destroy());
    upstream.on("close", () => socket.destroy());
  });
}

server.listen(port, "127.0.0.1", () => {
  console.log(`[serve-spa-static] ${rootAbs} → http://127.0.0.1:${port}`);
});
