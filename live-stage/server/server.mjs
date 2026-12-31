import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 代码树根 = live-stage/（pages/ scripts/ ability/ 在里面）；运行态根（out/ videos/ state.json）默认同根，可用 LIVE_STAGE_ROOT 指到别处。
const STAGE_ROOT = path.resolve(HERE, "..");
const ROOT = process.env.LIVE_STAGE_ROOT || STAGE_ROOT;
const OUT = path.join(ROOT, "out");
const VIDEOS = path.join(ROOT, "videos");
const LAYOUT = path.join(ROOT, "layout.json");
const ABILITY = path.join(STAGE_ROOT, "ability");
const PROFILES = path.join(ABILITY, "stage-present", "profiles.json");
const PORT = Number(process.env.STAGE_PORT || 8787);
const STATE = path.join(ROOT, "state.json");

const MIME = { ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4" };
// URL → [代码树里的相对路径, content-type]：分层仓把页面放 pages/、脚本放 scripts/、能力放 ability/。
const STATIC = {
  "/stage.html": ["pages/stage.html", "text/html; charset=utf-8"],
  "/cast.html": ["pages/cast.html", "text/html; charset=utf-8"],
  "/video.html": ["pages/video.html", "text/html; charset=utf-8"],
  "/layout.js": ["scripts/layout.js", "application/javascript; charset=utf-8"],
  "/meeting.html": ["pages/meeting.html", "text/html; charset=utf-8"],
  "/ability/stage-present/runtime.js": ["ability/stage-present/runtime.js", "application/javascript; charset=utf-8"],
};

// ---- stage-present 能力档案（频道无关：live / meeting / …） ----
// 代码树 profiles.json 只放默认档案；当前预设/自定义安全区属于运行态，落 LIVE_STAGE_ROOT/layout.json。
function readOverride() {
  try { return JSON.parse(fs.readFileSync(LAYOUT, "utf8")); } catch (e) { return null; }
}
function readProfiles() {
  const raw = JSON.parse(fs.readFileSync(PROFILES, "utf8"));
  const ov = readOverride();
  if (ov && ov.channels) {
    for (const [chName, o] of Object.entries(ov.channels)) {
      const ch = raw.channels && raw.channels[chName];
      if (!ch || !o) continue;
      if (o.current && ch.profiles[o.current]) ch.current = o.current;
      for (const [pk, patch] of Object.entries(o.profiles || {})) {
        if (!ch.profiles[pk] || !patch) continue;
        for (const k of ["top", "bottom", "left", "right"]) {
          if (typeof patch[k] === "number") ch.profiles[pk][k] = patch[k];
        }
      }
    }
  }
  return raw;
}
// 兼容旧接口：/layout.json 返回 live 频道的当前预设（扁平结构，字段与以前一致）
function readLayout(channel) {
  const raw = readProfiles();
  const chName = channel || "live";
  const ch = raw.channels[chName] || raw.channels.live;
  const key = ch.current || Object.keys(ch.profiles)[0];
  const p = ch.profiles[key] || {};
  return {
    version: raw.version,
    channel: chName,
    preset: key,
    title: p.title || key,
    desc: p.desc || "",
    top: p.top || 0,
    bottom: p.bottom || 0,
    left: p.left || 0,
    right: p.right || 0,
    canvas: ch.canvas || { w: 1080, h: 1920 },
    presets: Object.fromEntries(Object.entries(ch.profiles).map(([k, v]) => [k, { title: v.title, top: v.top, bottom: v.bottom, left: v.left, right: v.right }])),
  };
}
function setLayout(body) {
  const raw = readProfiles();
  const chName = body.channel || "live";
  const ch = raw.channels[chName];
  if (!ch) throw new Error("unknown channel " + chName);
  let key = ch.current;
  if (body.preset) {
    if (!ch.profiles[body.preset]) throw new Error("unknown preset " + body.preset);
    key = body.preset;
  }
  const changed = {};
  for (const k of ["top", "bottom", "left", "right"]) {
    if (typeof body[k] === "number") {
      ch.profiles[key][k] = body[k];
      changed[k] = body[k];
    }
  }
  ch.current = key;
  const ov = readOverride() || { version: 1, channels: {} };
  ov.channels = ov.channels || {};
  ov.channels[chName] = ov.channels[chName] || {};
  ov.channels[chName].current = key;
  if (Object.keys(changed).length) {
    ov.channels[chName].profiles = ov.channels[chName].profiles || {};
    ov.channels[chName].profiles[key] = { ...(ov.channels[chName].profiles[key] || {}), ...changed };
  }
  ov.updatedAt = new Date().toISOString();
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(LAYOUT, JSON.stringify(ov, null, 2) + "\n");
  return readLayout(chName);
}

function serveVideo(req, res, name) {
  const safe = path.basename(name);
  const fp = path.join(VIDEOS, safe);
  if (!fs.existsSync(fp)) { res.writeHead(404, { "content-type": "text/plain" }); res.end("no video"); return; }
  const st = fs.statSync(fp);
  const type = MIME[path.extname(safe).toLowerCase()] || "application/octet-stream";
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
    let start = m[1] ? parseInt(m[1], 10) : 0;
    let end = m[2] ? parseInt(m[2], 10) : st.size - 1;
    if (isNaN(start) || start < 0) start = 0;
    if (isNaN(end) || end >= st.size) end = st.size - 1;
    if (start > end) { res.writeHead(416, { "content-range": `bytes */${st.size}` }); res.end(); return; }
    res.writeHead(206, {
      "content-type": type,
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${st.size}`,
      "accept-ranges": "bytes",
      "cache-control": "no-store",
    });
    fs.createReadStream(fp, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "content-type": type, "content-length": st.size, "accept-ranges": "bytes", "cache-control": "no-store" });
  fs.createReadStream(fp).pipe(res);
}

http
  .createServer((req, res) => {
    const url = (req.url || "/").split("?")[0];
    if (req.method === "POST" && url === "/api/player") {
      let body = "";
      req.on("data", (c) => { body += c; if (body.length > 8192) req.destroy(); });
      req.on("end", () => {
        try { fs.writeFileSync(path.join(OUT, "video-state.json"), body); } catch (e) {}
        res.writeHead(204); res.end();
      });
      return;
    }
    if (req.method === "POST" && url === "/api/layout") {
      let body = "";
      req.on("data", (c) => { body += c; if (body.length > 4096) req.destroy(); });
      req.on("end", () => {
        try {
          const out = setLayout(JSON.parse(body || "{}"));
          res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          res.end(JSON.stringify(out));
        } catch (e) {
          res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }
    if (req.method === "POST" && url === "/api/state") {
      let body = "";
      req.on("data", (c) => { body += c; if (body.length > 65536) req.destroy(); });
      req.on("end", () => {
        try { fs.writeFileSync(STATE, body); res.writeHead(204); } catch (e) { res.writeHead(500); }
        res.end();
      });
      return;
    }
    if (url === "/layout.json") {
      let body = "{}";
      try { body = JSON.stringify(readLayout(new URLSearchParams((req.url || "").split("?")[1] || "").get("channel") || "live")); } catch (e) { body = JSON.stringify({ error: e.message }); }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
      return;
    }
    if (url === "/ability/stage-present/profiles.json") {
      let body = "{}";
      try { body = JSON.stringify(readProfiles()); } catch (e) { body = JSON.stringify({ error: e.message }); }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
      return;
    }
    if (url === "/ability/stage-present/ability.json" || url === "/ability/stage-present/SPEC.md") {
      const f = path.join(ABILITY, "stage-present", url.endsWith(".json") ? "ability.json" : "SPEC.md");
      if (!fs.existsSync(f)) { res.writeHead(404); res.end("missing"); return; }
      res.writeHead(200, { "content-type": url.endsWith(".json") ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8", "cache-control": "no-store" });
      res.end(fs.readFileSync(f));
      return;
    }
    if (url === "/state") {
      let body = "{}";
      const _ch = new URLSearchParams((req.url || "").split("?")[1] || "").get("channel") || "live";
      const _f = _ch === "meeting" ? path.join(OUT, "meeting-state.json") : STATE;
      try { body = fs.readFileSync(_f, "utf8"); } catch (e) { body = JSON.stringify({ q: null, a: "", speaking: false, count: 0 }); }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
      return;
    }
    if (STATIC[url]) {
      const [rel, mime] = STATIC[url];
      const f = path.join(STAGE_ROOT, rel);
      if (!fs.existsSync(f)) { res.writeHead(404); res.end("missing " + url); return; }
      res.writeHead(200, { "content-type": mime, "cache-control": "no-store" });
      res.end(fs.readFileSync(f));
      return;
    }
    if (url === "/videos.json") {
      const f = path.join(VIDEOS, "videos.json");
      const body = fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "{}";
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
      return;
    }
    if (url.startsWith("/videos/")) {
      serveVideo(req, res, decodeURIComponent(url.slice("/videos/".length)));
      return;
    }
    if (url === "/cast.jpg") {
      try {
        const buf = fs.readFileSync(path.join(OUT, "cast.jpg"));
        res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store" });
        res.end(buf);
      } catch (e) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("no frame");
      }
      return;
    }
    if (url === "/cast.json") {
      let body = "{}";
      try { body = fs.readFileSync(path.join(OUT, "cast.json"), "utf8"); } catch (e) {}
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
      return;
    }
    if (url === "/" || url === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(fs.readFileSync(path.join(STAGE_ROOT, "pages", "stage.html")));
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  })
  .listen(PORT, "127.0.0.1", () => console.log("stage server on http://127.0.0.1:" + PORT));
