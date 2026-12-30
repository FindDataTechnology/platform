#!/usr/bin/env node
// Minimal SPA static server for the mobile gates (CI + local).
//
// The gates need a real HTTP origin serving the built `web/dist`: `file://`
// breaks module loading and the router needs the index.html fallback for any
// deep link. Ten lines of node:http instead of a dev server dependency keeps CI
// install steps small and the measured bytes honest (no dev transforms).
//
// usage: node scripts/serve-spa-static.mjs --root web/dist --port 4173
import http from "node:http";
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
  const out = { root: "web/dist", port: 4173 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--root") out.root = argv[++i];
    else if (a === "--port") out.port = Number(argv[++i]);
  }
  return out;
}

const { root, port } = parseArgs(process.argv.slice(2));
const rootAbs = path.resolve(root);
if (!existsSync(path.join(rootAbs, "index.html"))) {
  console.error(`[serve-spa-static] ${rootAbs}/index.html 不存在：先构建 web`);
  process.exit(2);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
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
  createReadStream(file).pipe(res);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`[serve-spa-static] ${rootAbs} → http://127.0.0.1:${port}`);
});
