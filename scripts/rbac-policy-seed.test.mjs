import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "rbac-policy-seed.mjs");

function matchesResource(pattern, resource) {
  if (pattern === resource) return true;
  if (pattern.endsWith("/*")) return resource.startsWith(pattern.slice(0, -1));
  return false;
}

function startStub() {
  const policies = new Map();
  const calls = [];
  const server = http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "POST" && req.url === "/api/rbac/identity/sign") {
      return send(200, { ok: true, token: "stub-admin-token" });
    }
    if (req.method === "GET" && req.url === "/api/rbac/policies") {
      return send(200, { ok: true, policies: [...policies.values()], count: policies.size });
    }
    if (req.method === "POST" && req.url === "/api/rbac/policies") {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        calls.push(body);
        if (body.principal?.kind === "role") {
          const id = String(body.principal.id || "");
          const idx = id.indexOf(":");
          const teamFromId = idx > 0 ? id.slice(0, idx) : null;
          const teamId = teamFromId || body.teamId;
          if (!teamId) return send(400, { ok: false, code: "ROLE_TEAM_REQUIRED", error: "team required" });
          if (body.teamId && body.teamId !== teamId) return send(400, { ok: false, code: "ROLE_TEAM_MISMATCH" });
          const actions = Array.isArray(body.actions) ? body.actions : [];
          const allowed = [...policies.values()].some((p) => p.principal?.kind === "team"
            && p.principal.id === teamId
            && matchesResource(p.resource, body.resource)
            && actions.every((a) => (p.actions || []).includes(a)));
          if (!allowed) return send(400, { ok: false, code: "ROLE_OUT_OF_TEAM_SCOPE", error: "out of scope" });
        }
        const saved = { ...body, revokedAt: null };
        policies.set(body.id, saved);
        return send(201, { ok: true, policy: saved });
      });
      return;
    }
    send(404, { ok: false });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, policies, calls, base: `http://127.0.0.1:${port}` });
    });
  });
}

function runSeed(base, extra = []) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [SCRIPT, "--base", base, "--services", "ability", ...extra], {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, RBAC_ENTRY_ISSUER_TOKEN: "test-issuer-token" },
    }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve(stdout);
    });
  });
}

test("rbac-policy-seed: --team 先落团队策略再落团队前缀岗位策略，模板动作与 ability-auth 对齐", async () => {
  const stub = await startStub();
  try {
    const out = await runSeed(stub.base, ["--team", "finddata"]);
    assert.match(out, /added=34 present=0 updated=0 failed=0/);
    assert.equal(stub.policies.size, 34);
    const team = stub.policies.get("team-finddata-ability");
    assert.equal(team.principal.kind, "team");
    assert.equal(team.principal.id, "finddata");
    assert.equal(team.resource, "api:ability/*");
    assert.deepEqual([...team.actions].sort(), ["call", "create", "update"]);
    const viewer = stub.policies.get("ability-viewer-resolve");
    assert.deepEqual(viewer.principal, { kind: "role", id: "finddata:viewer" });
    assert.deepEqual(viewer.actions, ["call"]);
    const publish = stub.policies.get("ability-maintainer-publish");
    assert.deepEqual(publish.principal, { kind: "role", id: "finddata:maintainer" });
    assert.deepEqual(publish.actions, ["create"]);
    assert.deepEqual(stub.policies.get("ability-maintainer-relation-record").actions, ["create"]);
    // team policy must be created before the role declarations that depend on it
    assert.equal(stub.calls[0].id, "team-finddata-ability");
    // idempotent second run: nothing added or updated
    const again = await runSeed(stub.base, ["--team", "finddata", "--reconcile"]);
    assert.match(again, /added=0 present=34 updated=0 failed=0/);
  } finally {
    stub.server.close();
  }
});

test("rbac-policy-seed: --reconcile 修复漂移动作（update → create），无 --reconcile 保持不变", async () => {
  const stub = await startStub();
  try {
    await runSeed(stub.base, ["--team", "finddata"]);
    // Simulate a pre-fix policy whose action drifted.
    const drifted = { ...stub.policies.get("ability-maintainer-publish"), actions: ["update"] };
    stub.policies.set("ability-maintainer-publish", drifted);
    const noReconcile = await runSeed(stub.base, ["--team", "finddata"]);
    assert.match(noReconcile, /added=0 present=34 updated=0 failed=0/);
    assert.deepEqual(stub.policies.get("ability-maintainer-publish").actions, ["update"]);
    const reconciled = await runSeed(stub.base, ["--team", "finddata", "--reconcile"]);
    assert.match(reconciled, /added=0 present=33 updated=1 failed=0/);
    assert.deepEqual(stub.policies.get("ability-maintainer-publish").actions, ["create"]);
  } finally {
    stub.server.close();
  }
});

test("rbac-policy-seed: 无 --team 时岗位策略被 ROLE_TEAM_REQUIRED 拒绝并提示 --team", async () => {
  const stub = await startStub();
  try {
    let err;
    try { await runSeed(stub.base); } catch (e) { err = e; }
    assert.ok(err, "seed should fail without --team");
    assert.match(String(err.stderr || ""), /ROLE_TEAM_REQUIRED/);
    assert.match(String(err.stderr || ""), /--team/);
  } finally {
    stub.server.close();
  }
});