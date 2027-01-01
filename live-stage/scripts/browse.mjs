// 浏览器操控：按 scripts.json 里的步骤，在真实 Chrome 里执行 goto / click / scroll / wait
// 用法: node browse.mjs <scriptName>
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));           // live-stage/scripts
const STAGE_ROOT = path.resolve(HERE, "..");                          // live-stage
const RUN_ROOT = process.env.LIVE_STAGE_ROOT || STAGE_ROOT;           // 运行态根：out/ 在下面
const OUT = path.join(RUN_ROOT, "out");
const CDP_URL = "http://127.0.0.1:" + (process.env.CDP_PORT || "9222");
const SCRIPTS = JSON.parse(fs.readFileSync(process.env.LIVE_BROWSE_SCRIPTS || path.join(HERE, "scripts.json"), "utf8"));
const name = process.argv[2];
const steps = SCRIPTS[name];
if (!steps) {
  console.log("unknown script: " + name + " (have " + Object.keys(SCRIPTS).join(",") + ")");
  process.exit(2);
}

const log = [];
let hadErr = false;
try {
  const browser = await chromium.connectOverCDP(CDP_URL);
  const ctx = browser.contexts()[0];
  const page = ctx.pages()[0] || (await ctx.newPage());
  page.setDefaultTimeout(15000);

  // 去掉 HeadlessChrome 标识，避免被站点 WAF 当成爬虫
  try {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setUserAgentOverride", {
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
      acceptLanguage: "zh-CN,zh;q=0.9,en;q=0.8",
      platform: "Win32",
    });
  } catch (e) { log.push("UA override skip: " + String(e.message).slice(0, 60)); }

  for (const s of steps) {
    try {
      if (s.goto) {
        let blocked = false;
        let navOk = false;
        let lastReason = "";
        for (let attempt = 1; attempt <= 3; attempt++) {
          let resp = null;
          try {
            resp = await page.goto(s.goto, { waitUntil: "load", timeout: 30000 });
          } catch (e) {
            lastReason = "goto_error:" + String(e.message || e).split("\n")[0].slice(0, 80);
          }
          await page.waitForTimeout(1200);
          let body = "";
          try { body = await page.evaluate(() => (document.body ? document.body.innerText : "")); } catch (e) {}
          blocked = /访问已被拦截|Access (Forbidden|Denied)/.test(body || "");
          const status = resp ? resp.status() : 0;
          const httpBad = status >= 400;
          const empty = !String(body || "").trim();
          navOk = !!resp && !httpBad && !blocked && !empty;
          if (navOk) break;
          if (blocked) { log.push("WAF block try" + attempt + " -> reload"); lastReason = "blocked"; }
          else if (httpBad) { log.push("HTTP " + status + " try" + attempt); lastReason = "http_" + status; }
          else if (empty) { log.push("EMPTY try" + attempt); lastReason = "empty_page"; }
          else { log.push("NAVFAIL try" + attempt + (lastReason ? " " + lastReason : "")); if (!lastReason) lastReason = "navigation_failed"; }
        }
        if (!navOk) {
          const code = blocked ? 3 : 4;
          log.push((blocked ? "BLOCKED " : "PAGE_FAIL ") + s.goto + (lastReason ? " (" + lastReason + ")" : ""));
          console.log("BROWSE " + name + " :: " + log.join(" | "));
          process.exit(code);
        }
        log.push("goto " + s.goto);
      }
      if (s.click) {
        const loc = page.getByText(s.click, { exact: false }).first();
        await loc.waitFor({ state: "visible", timeout: 12000 });
        await loc.click({ timeout: 12000 });
        log.push("click " + s.click);
      }
      if (s.clickSel) {
        await page.click(s.clickSel, { timeout: 8000 });
        log.push("clickSel " + s.clickSel);
      }
      if (s.clickAt) {
        await page.mouse.click(s.clickAt[0], s.clickAt[1]);
        log.push("clickAt " + s.clickAt.join(","));
      }
      if (s.type) {
        await page.keyboard.type(s.type, { delay: 30 });
        log.push("type " + s.type);
      }
      if (s.scroll) {
        await page.mouse.wheel(0, s.scroll);
        log.push("scroll " + s.scroll);
      }
      if (s.wait) await page.waitForTimeout(s.wait);
      if (s.shot) {
        fs.mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, s.shot) });
        log.push("shot " + s.shot);
      }
    } catch (e) {
      hadErr = true;
      log.push("ERR(" + JSON.stringify(s) + ") " + String(e.message).split("\n")[0].slice(0, 120));
    }
  }
  if (hadErr) {
    console.log("BROWSE PARTIAL " + name + " :: " + log.join(" | "));
    process.exit(4);
  }
  console.log("BROWSE " + name + " :: " + log.join(" | "));
} catch (e) {
  console.log("BROWSE FAIL " + name + " :: " + String(e.message).split("\n")[0]);
  process.exit(1);
}
process.exit(0);
