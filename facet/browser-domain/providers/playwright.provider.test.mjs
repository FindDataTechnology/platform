// Playwright provider tests — no real browser needed: a fake playwright-core
// stands in for chromium, and the absence path is exercised against an
// environment with no browsers dir.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPlaywrightProvider } from "./playwright.js";
import { createBrowserBroker } from "../broker.js";
import { createContextStore } from "../context-store.js";

function fakePlaywright({ text = "Hello 登录成功 world", failGoto = null } = {}) {
  const seen = { gotos: [], screenshots: 0, closed: 0 };
  const page = {
    url: () => seen.lastUrl ?? "about:blank",
    async goto(url) {
      if (failGoto) throw new Error(failGoto);
      seen.gotos.push(url);
      seen.lastUrl = url;
    },
    async evaluate() {
      return text;
    },
    async screenshot() {
      seen.screenshots += 1;
      return Buffer.from("fake-png-bytes");
    },
    async waitForTimeout() {},
    locator(sel) {
      return {
        first() {
          return {
            async isVisible() {
              return text.includes(sel);
            },
            async click() {
              seen.lastClick = sel;
            },
            async fill(v) {
              seen.lastFill = [sel, v];
            },
            async waitFor() {},
          };
        },
      };
    },
    getByText(t) {
      return {
        first() {
          return {
            async click() {},
            async waitFor() {},
          };
        },
      };
    },
  };
  const browser = {
    async newContext() {
      return { async newPage() { return page; } };
    },
    async close() {
      seen.closed += 1;
    },
  };
  const mod = {
    chromium: {
      async launch(opts) {
        seen.launch = opts;
        return browser;
      },
    },
  };
  return { mod, seen };
}

// An existing file to satisfy the chromium existsSync gate; the fake never
// executes it.
const FAKE_CHROMIUM = new URL(import.meta.url).pathname;

test("无运行时：acquire/judge 如实 unavailable，租约如实拒绝", async () => {
  // env 指向空 browsers 目录 → resolveChromium 找不到 chromium
  const provider = createPlaywrightProvider({ env: { PLAYWRIGHT_BROWSERS_PATH: "/nonexistent-browsers-dir" } });
  const out = await provider.run({ sessionId: "playwright-1", steps: [{ op: "goto", url: "https://example.com" }] });
  assert.equal(out.status, "unknown");
  const acq = await provider.acquire();
  assert.equal(acq.ok, false);
  assert.match(acq.reason, /chromium|not installed/);
  assert.equal(provider.capabilities.cdp, false);
});

test("judge 走 broker A-form：goto/assertText/screenshot → pass + 证据落盘", async () => {
  const { mod, seen } = fakePlaywright();
  const evidenceRoot = mkdtempSync(path.join(tmpdir(), "pw-provider-"));
  try {
    const provider = createPlaywrightProvider({ playwright: mod, chromiumPath: FAKE_CHROMIUM, env: {} });
    const broker = createBrowserBroker({
      providers: { playwright: provider },
      contextStore: createContextStore(),
      order: ["playwright"],
      evidenceRoot,
    });
    const out = await broker.run({
      owner: "a@x.com",
      steps: [
        { op: "goto", url: "https://example.com" },
        { op: "assertText", text: "登录成功" },
        { op: "screenshot" },
      ],
    });
    assert.equal(out.status, "pass");
    assert.deepEqual(seen.gotos, ["https://example.com"]);
    assert.equal(seen.screenshots, 1);
    assert.equal(seen.closed, 1, "A-form session released (browser closed)");
    assert.ok(Array.isArray(out.evidence.artifacts) && out.evidence.artifacts.length === 1);
    assert.ok(out.evidence.artifacts[0].file || out.evidence.artifacts[0].path, "screenshot persisted by broker");
  } finally {
    rmSync(evidenceRoot, { recursive: true, force: true });
  }
});

test("assertText 未命中 → fail；没有可识别步骤 → unknown；租约无 CDP 句柄", async () => {
  const { mod } = fakePlaywright({ text: "nothing here" });
  const provider = createPlaywrightProvider({ playwright: mod, chromiumPath: FAKE_CHROMIUM, env: {} });
  const broker = createBrowserBroker({ providers: { playwright: provider }, contextStore: createContextStore(), order: ["playwright"], evidenceRoot: tmpdir() });
  const fail = await broker.run({ owner: "a@x.com", steps: [{ op: "assertText", text: "登录成功", timeout: 50 }] });
  assert.equal(fail.status, "fail");
  const unknown = await broker.run({ owner: "a@x.com", steps: [{ op: "teleport" }] });
  assert.equal(unknown.status, "unknown");
  const lease = await broker.acquire({ owner: "a@x.com" });
  assert.equal(lease.ok, false);
  assert.equal(lease.status, "unavailable");
  assert.match(lease.reason, /no CDP handle/);
  const lv = await broker.liveView({ owner: "a@x.com", sessionId: "playwright-1" });
  assert.equal(lv.ok, false);
});
