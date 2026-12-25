#!/usr/bin/env node
// Repro for the `ui-flow` scenario of the zhiyu mobile-recording evidence bundle.
//
// What is REAL here:
//   - the exported Expo Web app in APP_DIST is served as-is;
//   - Chrome (headless, 390x844) clicks the recording UI with a fake
//     microphone stream and renders the screenshots.
// What is MOCKED here:
//   - every /api/** response is fulfilled by page.route() in this script
//     (transcript chunks, AI minutes, topics, room send). No real backend or
//     model is called; backend HTTP E2E is scripts/test-voice-capture-minutes-e2e.mjs.
//
// Usage (from the repo root):
//   APP_DIST=/tmp/zhiyu-app-web-export \
//   SHOT_DIR=/tmp/zhiyu-repro-shots \
//   node docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/repro/recording-minutes-ui-e2e.mjs
//
// Env: APP_DIST (default /tmp/zhiyu-app-web-export), PORT (default 4399),
//      SHOT_DIR (default ./repro-shots), PLAYWRIGHT_MODULE (optional override).

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");
const ROOT = process.env.APP_DIST || "/tmp/zhiyu-app-web-export";
const PORT = Number(process.env.PORT || 4399);
const SHOT_DIR = path.resolve(process.env.SHOT_DIR || path.join(process.cwd(), "repro-shots"));
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

async function loadChromium() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    path.join(REPO_ROOT, "node_modules", "playwright", "index.mjs"),
    "playwright",
  ].filter(Boolean);
  const errors = [];
  for (const candidate of candidates) {
    try {
      const spec = candidate.startsWith("/") ? pathToFileURL(candidate).href : candidate;
      const mod = await import(spec);
      if (mod.chromium) return mod.chromium;
    } catch (err) {
      errors.push(`${candidate}: ${err?.message ?? err}`);
    }
  }
  throw new Error(`playwright not found (set PLAYWRIGHT_MODULE or install it):\n${errors.join("\n")}`);
}

if (!fs.existsSync(path.join(ROOT, "index.html"))) {
  console.error(`APP_DIST missing index.html: ${ROOT}`);
  console.error("Build it first: (cd app && npx expo export --platform web --output-dir " + ROOT + ")");
  process.exit(2);
}
fs.mkdirSync(SHOT_DIR, { recursive: true });

const chromium = await loadChromium();
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/") rel = "/index.html";
  let file = path.join(ROOT, rel);
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    const html = path.join(ROOT, `${rel.replace(/^\//, "")}.html`);
    file = fs.existsSync(html) ? html : path.join(ROOT, "index.html");
  }
  const ext = path.extname(file);
  res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
  ],
});
const context = await browser.newContext({
  permissions: ["microphone"],
  viewport: { width: 390, height: 844 },
});
await context.addInitScript((baseUrl) => {
  localStorage.setItem(
    "yizuo.app",
    JSON.stringify({
      state: {
        baseUrl,
        token: "tok-ui",
        email: "owner@x.test",
        locale: "zh-CN",
        mode: "work",
        facetBaseUrl: null,
        facetToken: null,
        facetEmail: null,
      },
      version: 0,
    }),
  );
}, `http://127.0.0.1:${PORT}`);

const calls = [];
const roomBodies = [];
let chunkCount = 0;
let minutesCount = 0;
const MINUTES = {
  title: "合同评审",
  overview: "团队确认付款周期从 60 天改为 30 天，法务周五前复核第三条。",
  keyPoints: ["付款周期改为 30 天", "补充保密条款"],
  decisions: ["付款周期按 30 天执行"],
  actionItems: [{ task: "复核合同第三条", owner: "法务", due: "周五" }],
  followUps: ["违约金比例是否同步调整"],
  markdown: "# 合同评审\n\n## 要点\n- 付款周期改为 30 天\n- 补充保密条款",
  model: "mock-ui",
  cached: false,
};
const page = await context.newPage();
page.on("console", (m) => {
  if (m.type() === "error" || m.type() === "warning") console.log(`[console.${m.type()}] ${m.text()}`);
});
page.on("pageerror", (e) => console.log(`[pageerror] ${e.message}`));

await page.route("**/api/**", async (route) => {
  const req = route.request();
  const url = new URL(req.url());
  const p = url.pathname;
  const method = req.method();
  calls.push(`${method} ${p}`);
  const json = (body, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  if (p === "/api/voice/status") return json({ available: true, enabled: true });
  if (p === "/api/config") return json({ voice: { enabled: true } });
  if (p === "/api/inbox") return json({ waiting: 0, items: [] });
  if (method === "POST" && p === "/api/voice/captures") {
    return json({ capture: { id: "cap_ui_1", status: "recording" } }, 201);
  }
  if (method === "POST" && /^\/api\/voice\/captures\/[^/]+\/chunks$/.test(p)) {
    const seq = chunkCount++;
    const text = seq === 0 ? "我们今天确认付款周期改为三十天" : "下周五前法务复核合同第三条";
    return json({
      chunk: { seq, status: "done", text, attempts: 1, hasAudio: false },
      budget: { minutes: 1, minutesLimit: 60, usd: 0, usdLimit: 1, resetsAt: null },
    });
  }
  if (method === "POST" && /^\/api\/voice\/captures\/[^/]+\/finish$/.test(p)) {
    return json({
      capture: { id: "cap_ui_1", status: "finished" },
      segments: [
        { seq: 0, startMs: 0, text: "我们今天确认付款周期改为三十天" },
        { seq: 1, startMs: 1500, text: "下周五前法务复核合同第三条" },
      ],
    });
  }
  if (method === "POST" && /^\/api\/voice\/captures\/[^/]+\/minutes$/.test(p)) {
    minutesCount += 1;
    return json({ minutes: { ...MINUTES, title: minutesCount === 1 ? "合同评审" : "合同评审（修订）", cached: false } });
  }
  if (method === "GET" && p === "/api/zhiyu/topics") {
    return json({
      topics: [
        { id: "zy_aaaaaaaaaaaaaaa1", title: "合同评审话题", stats: { messages: 2, lastMessage: { preview: "付款周期改为 30 天" } } },
      ],
    });
  }
  if (method === "POST" && p === "/api/zhiyu/topics") {
    const body = req.postDataJSON();
    return json({ topic: { id: "zy_bbbbbbbbbbbbbbb2", title: body.title || "新话题", stats: { messages: 0 } } });
  }
  if (method === "POST" && /^\/api\/voice\/captures\/[^/]+\/zhiyu-room$/.test(p)) {
    const body = req.postDataJSON();
    roomBodies.push(body);
    return json({ ok: true, roomId: body.roomId, messages: 2, minutesSent: true, minutes: { seq: 9, duplicate: false } });
  }
  return json({});
});

try {
  const startedAt = new Date().toISOString();
  console.log(`ui repro started: ${startedAt} app_dist=${ROOT} viewport=390x844 api=mock`);
  await page.goto(`http://127.0.0.1:${PORT}/work`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForSelector('[data-testid="capture-entry"]', { timeout: 20000 });
  console.log("capture entry visible");
  await page.screenshot({ path: path.join(SHOT_DIR, "01-entry.png") });

  await page.click('[data-testid="capture-entry"]');
  await page.waitForSelector('[data-testid="capture-stop"]', { timeout: 15000 });
  console.log("recording started");
  await page.waitForTimeout(1600);

  await page.click('[data-testid="capture-pause"]');
  await page.waitForSelector('[data-testid="capture-timer"]', { timeout: 5000 });
  await page.waitForFunction(
    () => document.body.innerText.includes("付款周期改为三十天") || document.body.innerText.includes("确认付款周期"),
    null,
    { timeout: 10000 },
  );
  console.log("paused and first live caption rendered");
  await page.screenshot({ path: path.join(SHOT_DIR, "02-paused-live.png") });

  await page.click('[data-testid="capture-pause"]');
  await page.waitForTimeout(1500);
  await page.click('[data-testid="capture-stop"]');
  await page.waitForSelector('[data-testid="capture-minutes-edit"]', { timeout: 20000 });
  await page.waitForFunction(() => document.body.innerText.includes("合同评审"), null, { timeout: 5000 });
  console.log("result rendered with AI minutes");
  await page.screenshot({ path: path.join(SHOT_DIR, "03-result-minutes.png"), fullPage: true });

  await page.click('[data-testid="capture-minutes-edit"]');
  await page.waitForSelector('[data-testid="capture-minutes-editor"]', { timeout: 5000 });
  const edited = "# 合同评审（我改过）\n\n## 要点\n- 付款周期改为 30 天（人工确认）";
  await page.fill('[data-testid="capture-minutes-editor"]', edited);
  await page.click('[data-testid="capture-minutes-edit"]');
  await page.click('[data-testid="capture-open-picker"]');
  await page.waitForSelector('[data-testid="capture-topic-zy_aaaaaaaaaaaaaaa1"]', { timeout: 10000 });
  console.log("topic picker loaded topics");
  await page.screenshot({ path: path.join(SHOT_DIR, "04-picker.png"), fullPage: true });
  await page.click('[data-testid="capture-topic-zy_aaaaaaaaaaaaaaa1"]');
  await page.click('[data-testid="capture-send-topic"]');
  await page.waitForFunction(() => document.body.innerText.includes("已送入"), null, { timeout: 10000 });
  console.log("sent to topic, success card rendered");
  await page.screenshot({ path: path.join(SHOT_DIR, "05-sent.png"), fullPage: true });

  const sentBody = calls.filter((c) => c.includes("zhiyu-room"));
  console.log("api calls:", calls.join(" | "));
  console.log("zhiyu-room calls:", sentBody.length);
  console.log("zhiyu-room body:", JSON.stringify(roomBodies[0]));
  if (!roomBodies[0] || roomBodies[0].minutesMarkdown !== edited || roomBodies[0].confirm !== true || roomBodies[0].roomId !== "zy_aaaaaaaaaaaaaaa1") {
    throw new Error("zhiyu-room payload did not carry the edited minutes / room / confirm");
  }
  fs.writeFileSync(path.join(SHOT_DIR, "zhiyu-room-request.json"), `${JSON.stringify(roomBodies[0], null, 2)}\n`);
  console.log(`UI E2E PASS (api mocked) screenshots=${SHOT_DIR}`);
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}