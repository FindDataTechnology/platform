// Regression test for scripts/serve-spa-static.mjs socket resilience.
//
// The api-backed viewport lane (CI + local) runs this proxy in front of the
// built web/dist + a live server.js. When the browser navigates to the next
// route it resets the socket of the in-flight request and of the socket.io
// WebSocket upgrade. Before the fix that ECONNRESET arrived as an unhandled
// 'error' event on a raw socket and killed the proxy mid-audit, so the gate
// audited blank pages (state=unmarked js=0.0KB) and the baseline update
// recorded 0 bytes. This test pins the proxy alive across both resets.
//
// Real processes only: a real proxy child process, a real upstream HTTP
// server (with a real upgrade socket) and real TCP clients that abort with
// RST (resetAndDestroy).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "serve-spa-static.mjs");

const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

const freePort = async () => {
  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise((r) => probe.close(r));
  return port;
};

const waitFor = async (fn, ms = 8000) => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try {
      if (await fn()) return true;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};

test("serve-spa-static survives client RST on an in-flight API call and on a WebSocket upgrade", async (t) => {
  const webRoot = mkdtempSync(path.join(tmpdir(), "spa-static-root-"));
  writeFileSync(path.join(webRoot, "index.html"), "<!doctype html><title>spa</title>");
  writeFileSync(path.join(webRoot, "app.js"), "console.log('ok');");

  // Upstream API: /api/ok answers, /api/slow never answers (client aborts it),
  // upgrade accepts the handshake and then holds the socket open.
  const api = http.createServer((req, res) => {
    if (req.url === "/api/ok") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/api/slow") return; // hang: the client will reset
    res.writeHead(404).end("nope");
  });
  const upgraded = [];
  api.on("upgrade", (_req, socket) => {
    upgraded.push(socket);
    socket.on("error", () => {});
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
  });
  const apiPort = await listen(api);
  t.after(() => {
    for (const s of upgraded) s.destroy();
    api.close();
    rmSync(webRoot, { recursive: true, force: true });
  });

  const port = await freePort();
  const child = spawn(process.execPath, [SCRIPT, "--root", webRoot, "--port", String(port), "--api", `http://127.0.0.1:${apiPort}`], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr += d;
  });
  let exited = null;
  child.on("exit", (code) => {
    exited = code;
  });
  t.after(() => {
    if (exited === null) child.kill("SIGKILL");
  });

  assert.ok(await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok), "proxy should come up");

  // 1) baseline: static + proxy answer before any abort.
  const before = await fetch(`http://127.0.0.1:${port}/api/ok`).then((r) => r.json());
  assert.deepEqual(before, { ok: true });

  // 2) in-flight API request, client resets its socket (RST).
  await new Promise((resolve) => {
    const c = net.connect(port, "127.0.0.1", () => {
      c.write("GET /api/slow HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
      setTimeout(() => {
        c.resetAndDestroy();
        resolve();
      }, 50);
    });
    c.on("error", () => resolve());
  });
  await new Promise((r) => setTimeout(r, 150));

  // 3) WebSocket upgrade, client resets its socket after the 101 handshake.
  await new Promise((resolve) => {
    const c = net.connect(port, "127.0.0.1", () => {
      c.write(
        "GET /socket.io/?EIO=4&transport=websocket HTTP/1.1\r\nHost: 127.0.0.1\r\n" +
          // Upstream is the fake server below (it does not validate the key), so a
          // low-entropy placeholder is enough — the RFC sample nonce trips the
          // public-snapshot gitleaks generic-api-key rule.
          "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: test\r\nSec-WebSocket-Version: 13\r\n\r\n",
      );
    });
    c.once("data", () => {
      c.resetAndDestroy();
      resolve();
    });
    c.on("error", () => resolve());
    setTimeout(() => {
      c.destroy();
      resolve();
    }, 1500);
  });
  await new Promise((r) => setTimeout(r, 150));

  assert.equal(exited, null, `proxy must still be alive after aborts; exited=${exited} stderr=${stderr}`);
  const after = await fetch(`http://127.0.0.1:${port}/api/ok`).then((r) => r.json());
  assert.deepEqual(after, { ok: true }, "API proxy still answers after the resets");
  assert.equal(await fetch(`http://127.0.0.1:${port}/app.js`).then((r) => r.status), 200, "static files still served");
});
