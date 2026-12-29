import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function startStub() {
  const policies = new Map([["acp-chat-viewer-harnesses-list", { id: "acp-chat-viewer-harnesses-list" }]]);
  let posts = 0;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.method === "POST" && req.url === "/api/rbac/identity/sign") {
        if (req.headers["x-rbac-issuer-token"] !== "issuer-test") {
          res.statusCode = 403;
          return res.end(JSON.stringify({ ok: false }));
        }
        const body = JSON.parse(raw || "{}");
        if (body.principal?.kind !== "agent" || body.principal?.roleId !== "admin") {
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, code: "PRINCIPAL_REQUIRED" }));
        }
        return res.end(JSON.stringify({ ok: true, token: "rbac1.test" }));
      }
      if (req.headers["x-rbac-identity"] !== "rbac1.test") {
        res.statusCode = 401;
        return res.end(JSON.stringify({ ok: false }));
      }
      if (req.method === "GET" && req.url === "/api/rbac/policies") {
        return res.end(JSON.stringify({ policies: [...policies.values()] }));
      }
      if (req.method === "POST" && req.url === "/api/rbac/policies") {
        posts++;
        const p = JSON.parse(raw);
        policies.set(p.id, p);
        return res.end(JSON.stringify({ ok: true, policy: p }));
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false }));
    });
  });
  return new Promise((resolveReady) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolveReady({ server, base: `http://127.0.0.1:${port}`, policies, postCount: () => posts });
    });
  });
}

function runSeed(base) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, ["scripts/rbac-policy-seed.mjs", "--base", base, "--services", "acp-chat"], {
      cwd: ROOT,
      env: { ...process.env, RBAC_ENTRY_ISSUER_TOKEN: "issuer-test" },
    });
    let out = "";
    child.stdout.on("data", (c) => {
      out += c;
    });
    child.stderr.on("data", (c) => {
      out += c;
    });
    child.on("close", (code) => resolveRun({ code, out }));
  });
}

test("rbac-policy-seed creates missing templates and is idempotent", async () => {
  const stub = await startStub();
  try {
    const first = await runSeed(stub.base);
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /RBAC_POLICY_SEED services=acp-chat added=124 present=1 updated=0 failed=0/);
    assert.equal(stub.postCount(), 124);

    const second = await runSeed(stub.base);
    assert.equal(second.code, 0, second.out);
    assert.match(second.out, /RBAC_POLICY_SEED services=acp-chat added=0 present=125 updated=0 failed=0/);
    assert.equal(stub.postCount(), 124);
  } finally {
    await new Promise((r) => stub.server.close(r));
  }
});