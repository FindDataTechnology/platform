// Unit tests for the SPA static-headers leaf (openspec:
// harden-spa-shell-resilience, task 1.1). Framework-free, runs under plain
// node via `npm run test:unit`.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applySpaHeaders,
  HASHED_ASSET_CACHE_CONTROL,
  hasBrowserSession,
  isHashedAsset,
  SESSION_COOKIE_NAME,
  SHELL_CACHE_CONTROL,
  shellHtmlForVisitor,
  spaCacheControlFor,
  stripCopilotLoader,
} from "../lib/spa-static-headers.js";

test("content-hashed JS/CSS under assets/ is immutable", () => {
  assert.equal(isHashedAsset("/repo/web/dist/assets/index-D4tG9xQz.js"), true);
  assert.equal(isHashedAsset("/repo/web/dist/assets/ZhiyuPage-Bq_8wLm2.css"), true);
  assert.equal(spaCacheControlFor("/repo/web/dist/assets/index-D4tG9xQz.js"), HASHED_ASSET_CACHE_CONTROL);
});

test("the shell and non-hashed files are no-cache", () => {
  assert.equal(isHashedAsset("/repo/web/dist/index.html"), false);
  // an assets/ file WITHOUT the hash shape still revalidates
  assert.equal(isHashedAsset("/repo/web/dist/assets/logo.png"), false);
  assert.equal(spaCacheControlFor("/repo/web/dist/index.html"), SHELL_CACHE_CONTROL);
});

test("applySpaHeaders sets the right header per file", () => {
  const set = {};
  const res = { setHeader: (k, v) => (set[k] = v) };
  applySpaHeaders(res, "/d/assets/index-D4tG9xQz.js");
  assert.equal(set["Cache-Control"], HASHED_ASSET_CACHE_CONTROL);
  applySpaHeaders(res, "/d/index.html");
  assert.equal(set["Cache-Control"], SHELL_CACHE_CONTROL);
});

test("stripCopilotLoader drops the wanxing copilot loader and nothing else", () => {
  const html = [
    '<div id="root"></div>',
    '<script type="module" src="/src/main.tsx"></script>',
    '<script src="https://wanxing.finddatatech.cloud/copilot.js" data-line="yizuo" data-open="0" defer></script>',
    "</body>",
  ].join("\n");
  const out = stripCopilotLoader(html);
  assert.ok(!out.includes("copilot.js"), "copilot loader is gone");
  assert.ok(out.includes('<script type="module" src="/src/main.tsx"></script>'), "the app bundle stays");
  assert.ok(out.includes('<div id="root"></div>'), "the mount node stays");
  // a shell without the loader is unchanged
  assert.equal(stripCopilotLoader('<div id="root"></div>'), '<div id="root"></div>');
});

test("hasBrowserSession reads the paas_session cookie without verifying it", () => {
  assert.equal(SESSION_COOKIE_NAME, "paas_session");
  assert.equal(hasBrowserSession(undefined), false);
  assert.equal(hasBrowserSession(""), false);
  assert.equal(hasBrowserSession("paas_oauth_state=abc"), false, "other cookies do not count");
  assert.equal(hasBrowserSession("paas_session="), false, "an empty value is not a session");
  assert.equal(hasBrowserSession("a=1; paas_session=eyJhbGciOi.payload.sig; b=2"), true);
  assert.equal(hasBrowserSession("paas_session=xyz"), true);
  // a cookie whose NAME merely ends with the session name must not match
  assert.equal(hasBrowserSession("my_paas_session=xyz"), false);
});

test("shellHtmlForVisitor keeps the copilot only for signed-in requests", () => {
  const shell = [
    '<div id="root"></div>',
    '<script type="module" src="/assets/index-abc12345.js"></script>',
    '<script src="https://wanxing.finddatatech.cloud/copilot.js" defer></script>',
  ].join("\n");
  const anon = shellHtmlForVisitor(shell, { cookieHeader: "" });
  assert.ok(!anon.includes("copilot.js"), "anonymous first paint drops the copilot");
  assert.ok(anon.includes("/assets/index-abc12345.js"), "the app bundle stays");
  const signed = shellHtmlForVisitor(shell, { cookieHeader: "paas_session=xyz" });
  assert.equal(signed, shell, "signed-in shell is byte-identical");
  // no options at all behaves like anonymous (the safer default)
  assert.ok(!shellHtmlForVisitor(shell).includes("copilot.js"));
});

// 接线断言：两个 SPA 入口都要「匿名裁剪 + 登录原样」，且 static 必须 index:false
// —— 否则 express.static 会先把 dist/index.html 原样吐出去，SPA 兜底根本轮不到，
// 匿名访客照样挂副驾、也拿不到 Vary: Cookie。纯函数对了但接线错了同样是缺陷。
test("both SPA servers wire the anonymous-strip shell and index:false static", async () => {
  const { readFileSync } = await import("node:fs");
  for (const file of ["gateway/index.js", "server/routes/misc.js"]) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(src, /express\.static\(WEB_DIST, \{ index: false/, `${file}: static 必须 index:false`);
    assert.match(src, /hasBrowserSession\(req\.headers\.cookie\)/, `${file}: 按会话 cookie 分流`);
    assert.match(src, /shellHtmlForVisitor\(/, `${file}: 匿名走裁剪壳`);
    assert.match(src, /Vary.*Cookie|Vary: "Cookie"/, `${file}: 壳要带 Vary: Cookie`);
  }
});
