// 浏览器画面直播：连接 headless Chrome (CDP 9222)，把它的实时画面帧写到 out/cast.jpg
// 由 OBS 的 BrowserCast 浏览器源（/cast.html）轮询显示
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 分层仓：运行态根默认 live-stage/（out/ 在里面），可用 LIVE_STAGE_ROOT 指到别处；CDP 端口默认 9222，可用 CDP_PORT 覆盖。
const ROOT = process.env.LIVE_STAGE_ROOT || path.resolve(HERE, "..");
const OUT = path.join(ROOT, "out");
const CDP_URL = "http://127.0.0.1:" + (process.env.CDP_PORT || "9222");
const CAST = path.join(OUT, "cast.jpg");
const META = path.join(OUT, "cast.json");
fs.mkdirSync(OUT, { recursive: true });

let frame = 0;

async function main() {
  let browser = null;
  for (;;) {
    try { browser = await chromium.connectOverCDP(CDP_URL); break; }
    catch (e) { console.log("wait chrome: " + e.message.split("\n")[0]); await new Promise((r) => setTimeout(r, 2000)); }
  }
  const ctx = browser.contexts()[0];
  let page = ctx.pages()[0];
  if (!page) page = await ctx.newPage();
  console.log("connected; page=" + page.url());

  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Page.enable");
  cdp.on("Page.screencastFrame", async (f) => {
    try {
      const buf = Buffer.from(f.data, "base64");
      fs.writeFileSync(CAST + ".tmp", buf);
      fs.renameSync(CAST + ".tmp", CAST);
      frame++;
      await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId });
    } catch (e) {}
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 72, maxWidth: 1080, maxHeight: 1350, everyNthFrame: 1 });
  console.log("screencast started");

  setInterval(() => {
    try { fs.writeFileSync(META, JSON.stringify({ ts: Date.now(), url: page.url(), frames: frame })); } catch (e) {}
  }, 2000);
}

main().catch((e) => { console.log("ERR " + e.message); process.exit(1); });
