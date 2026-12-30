// ── 入口签发 + RBAC_IDENTITY_REQUIRE=1 严格模式真实进程实证 ──────────────────
//
// 起一个独立 Facet 子进程（共享 tide PG、loopback 本地 owner 会话），验证：
//   1. 严格模式下人类 owner 会话仍可访问 /api/rbac/settings 并读到 identity posture；
//   2. 人类会话与独立入口 bearer 都能经 POST /api/rbac/identity/sign 签出 rbac1 短票；
//   3. 裸 x-facet-agent-id / 伪造凭证在授权面与写路由中间件都被 401 拒绝；
//   4. 用签出的短票调用 /api/rbac/authorize 命中 allow 策略，并在写路由中间件放行；
//   5. 签发动作在 rbac_decisions 留审计记录；
//   6. 清理临时策略、杀掉子进程、删除临时数据目录。
//
// 复跑：node scripts/rbac-entry-identity-check.mjs
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { verifyIdentityToken } from "../lib/rbac-identity.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SECRET = randomBytes(24).toString("hex");
const ISSUER_TOKEN = randomBytes(24).toString("hex");
const AUDIENCE = "facet-entry-check";

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitHealth(base, child, getLog, timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`Facet 子进程提前退出 code=${child.exitCode}\n${getLog().slice(-2000)}`);
    }
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch {
      // still booting
    }
    await sleep(300);
  }
  throw new Error(`Facet 未在 ${timeoutMs}ms 内就绪\n${getLog().slice(-2000)}`);
}

async function jsonFetch(base, path, { method = "GET", headers = {}, body } = {}) {
  const h = { ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  const r = await fetch(base + path, {
    method,
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text.slice(0, 300) };
  }
  return { status: r.status, body: json, text, headers: r.headers };
}

async function main() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataRoot = mkdtempSync(join(tmpdir(), "rbac-entry-check-"));
  let log = "";
  const child = spawn(process.execPath, ["facet/index.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      FACET_DATA_ROOT: dataRoot,
      TIDE_PG_HOST: process.env.TIDE_PG_HOST || "127.0.0.1",
      TIDE_PG_PORT: process.env.TIDE_PG_PORT || "5432",
      TIDE_PG_USER: process.env.TIDE_PG_USER || "fd",
      TIDE_PG_DATABASE: process.env.TIDE_PG_DATABASE || "tide",
      RBAC_IDENTITY_SECRET: SECRET,
      RBAC_IDENTITY_REQUIRE: "1",
      RBAC_IDENTITY_AUDIENCE: AUDIENCE,
      RBAC_ENTRY_ISSUER_TOKEN: ISSUER_TOKEN,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => {
    log = (log + d.toString()).slice(-12000);
  });
  child.stderr.on("data", (d) => {
    log = (log + d.toString()).slice(-12000);
  });

  const rows = [];
  let pass = 0;
  let fail = 0;
  const check = async (name, fn) => {
    try {
      const detail = await fn();
      rows.push({ name, ok: true, detail: detail || "" });
      pass++;
      console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
    } catch (e) {
      rows.push({ name, ok: false, detail: e.message });
      fail++;
      console.log(`FAIL ${name} — ${e.message}`);
    }
  };
  const assert = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };

  const policyIds = [];
  let agentToken = "";
  let serviceToken = "";
  // A1 严格身份模式裁决面：用一次性主体（无任何策略）验证 default-deny 与审计 row。
  const probeId = `rbac-probe-${process.pid}-${randomUUID().slice(0, 8)}`;
  let probeToken = "";
  try {
    await waitHealth(base, child, () => log);

    await check("严格模式下人类 owner 会话可读 settings 且 posture 正确", async () => {
      const r = await jsonFetch(base, "/api/rbac/settings");
      assert(r.status === 200, `status=${r.status} body=${r.text.slice(0, 200)}`);
      const id = r.body.identity || {};
      assert(id.configured === true, `configured=${id.configured}`);
      assert(id.require === true, `require=${id.require}`);
      assert(id.expectedAudience === AUDIENCE, `audience=${id.expectedAudience}`);
      assert(id.entryIssuerConfigured === true, `entryIssuerConfigured=${id.entryIssuerConfigured}`);
      assert(!r.text.includes(SECRET), "响应泄露了 RBAC_IDENTITY_SECRET");
      assert(!r.text.includes(ISSUER_TOKEN), "响应泄露了 RBAC_ENTRY_ISSUER_TOKEN");
      return `identity=${JSON.stringify(id)}`;
    });

    await check("人类会话调用 identity/sign 签出可验签短票", async () => {
      const r = await jsonFetch(base, "/api/rbac/identity/sign", {
        method: "POST",
        body: { principal: { kind: "agent", id: "entry-agent" }, ttlSec: 120 },
      });
      assert(r.status === 200, `status=${r.status} body=${r.text.slice(0, 300)}`);
      assert(/^rbac1\./.test(r.body.token || ""), "token 不是 rbac1 前缀");
      assert(r.body.issuedBy === "human", `issuedBy=${r.body.issuedBy}`);
      assert(!r.text.includes(SECRET), "签发响应泄露密钥");
      const verified = verifyIdentityToken(r.body.token, {
        secret: SECRET,
        expectedAudience: AUDIENCE,
        maxTtlSec: 3600,
      });
      assert(verified.ok, `本机验签失败：${verified.code}`);
      assert(verified.principal.id === "entry-agent", `principal.id=${verified.principal.id}`);
      agentToken = r.body.token;
      return `expiresAt=${r.body.expiresAt} ttl=${r.body.ttlSec}`;
    });

    await check("独立入口 bearer 同样可签发", async () => {
      const r = await jsonFetch(base, "/api/rbac/identity/sign", {
        method: "POST",
        headers: { "x-rbac-issuer-token": ISSUER_TOKEN },
        body: { principal: { kind: "service", id: "entry-gateway" }, ttlSec: 60 },
      });
      assert(r.status === 200, `status=${r.status} body=${r.text.slice(0, 300)}`);
      assert(String(r.body.issuedBy || "").includes("issuer-token"), `issuedBy=${r.body.issuedBy}`);
      assert(/^rbac1\./.test(r.body.token || ""), "token 不是 rbac1 前缀");
      serviceToken = r.body.token;
      const chk = await jsonFetch(base, "/api/rbac/authorize", {
        method: "POST",
        headers: { "x-rbac-identity": serviceToken },
        body: { action: "read", resource: "api:entry-check/read" },
      });
      assert(chk.status === 200, `service token authorize status=${chk.status}`);
      assert(chk.body.principal.kind === "service" && chk.body.principal.id === "entry-gateway", `principal=${JSON.stringify(chk.body.principal)}`);
      return `issuedBy=${r.body.issuedBy} servicePrincipal=${chk.body.principal.id}`;
    });

    await check("严格模式拒绝裸 x-facet-agent-id（授权面 401）", async () => {
      const r = await jsonFetch(base, "/api/rbac/authorize", {
        method: "POST",
        headers: { "x-facet-agent-id": "entry-agent" },
        body: { action: "read", resource: "api:entry-check/read" },
      });
      assert(r.status === 401, `status=${r.status} body=${r.text.slice(0, 200)}`);
      assert(r.body.code === "RBAC_IDENTITY_INVALID", `code=${r.body.code}`);
      assert(r.body.reasonCode === "RBAC_IDENTITY_REQUIRED", `reasonCode=${r.body.reasonCode}`);
      return `code=${r.body.code} reasonCode=${r.body.reasonCode}`;
    });

    await check("严格模式拒绝伪造签名凭证（401 BAD_SIGNATURE）", async () => {
      const forged = "rbac1." + Buffer.from(JSON.stringify({ v: 1, kind: "agent", id: "entry-agent", iat: 1, exp: 9999999999, iss: "facet" })).toString("base64url") + ".deadbeef";
      const r = await jsonFetch(base, "/api/rbac/authorize", {
        method: "POST",
        headers: { "x-rbac-identity": forged },
        body: { action: "read", resource: "api:entry-check/read" },
      });
      assert(r.status === 401, `status=${r.status} body=${r.text.slice(0, 200)}`);
      assert(r.body.code === "RBAC_IDENTITY_INVALID", `code=${r.body.code}`);
      assert(r.body.reasonCode === "BAD_SIGNATURE", `reasonCode=${r.body.reasonCode}`);
      return `reasonCode=${r.body.reasonCode}`;
    });

    await check("合法短票 authorize 未授权资源返回 200 default-deny", async () => {
      const signed = await jsonFetch(base, "/api/rbac/identity/sign", {
        method: "POST",
        headers: { "x-rbac-issuer-token": ISSUER_TOKEN },
        body: { principal: { kind: "agent", id: probeId }, ttlSec: 60 },
      });
      assert(signed.status === 200, `probe sign status=${signed.status} body=${signed.text.slice(0, 200)}`);
      probeToken = signed.body.token;
      const r = await jsonFetch(base, "/api/rbac/authorize", {
        method: "POST",
        headers: { "x-rbac-identity": probeToken },
        body: { action: "read", resource: "api:prod-rbac-probe/read" },
      });
      assert(r.status === 200, `status=${r.status} body=${r.text.slice(0, 200)}`);
      assert(r.body.decision === false, `decision=${r.body.decision}`);
      assert(r.body.verdict === "default-deny", `verdict=${r.body.verdict}`);
      assert(r.body.principal?.id === probeId, `principal=${JSON.stringify(r.body.principal)}`);
      return `status=200 decision=false verdict=${r.body.verdict}`;
    });

    let readPolicyId = "";
    await check("合法短票命中 allow 策略（authorize decision=true）", async () => {
      readPolicyId = `entry-check-read-${process.pid}-${randomUUID().slice(0, 8)}`;
      const created = await jsonFetch(base, "/api/rbac/policies", {
        method: "POST",
        body: {
          id: readPolicyId,
          principal: { kind: "agent", id: "entry-agent" },
          resource: "api:entry-check/read",
          actions: ["read"],
          effect: "allow",
          mode: "enforce",
        },
      });
      assert(created.status === 201, `policy create status=${created.status} body=${created.text.slice(0, 200)}`);
      policyIds.push(readPolicyId);
      const r = await jsonFetch(base, "/api/rbac/authorize", {
        method: "POST",
        headers: { "x-rbac-identity": agentToken },
        body: { action: "read", resource: "api:entry-check/read" },
      });
      assert(r.status === 200, `status=${r.status} body=${r.text.slice(0, 200)}`);
      assert(r.body.decision === true, `decision=${r.body.decision}`);
      assert(r.body.principal.id === "entry-agent", `principal=${JSON.stringify(r.body.principal)}`);
      return `decision=true verdict=${r.body.verdict} tokenKind=agent`;
    });

    await check("写路由中间件拒绝裸身份头（401 RBAC_IDENTITY_REQUIRED）", async () => {
      const r = await jsonFetch(base, "/api/mypacks", {
        method: "POST",
        headers: { "x-facet-agent-id": "entry-agent" },
        body: {},
      });
      assert(r.status === 401, `status=${r.status} body=${r.text.slice(0, 200)}`);
      assert(r.body.code === "RBAC_IDENTITY_INVALID", `code=${r.body.code}`);
      assert(r.body.reasonCode === "RBAC_IDENTITY_REQUIRED", `reasonCode=${r.body.reasonCode}`);
      return `status=401 reasonCode=${r.body.reasonCode}`;
    });

    await check("合法短票写路由 default-deny 返回 403 RBAC_DENIED", async () => {
      const r = await jsonFetch(base, "/api/mypacks", {
        method: "POST",
        headers: { "x-rbac-identity": probeToken },
        body: {},
      });
      assert(r.status === 403, `status=${r.status} body=${r.text.slice(0, 200)}`);
      assert(r.body.code === "RBAC_DENIED", `code=${r.body.code}`);
      assert(r.body.verdict === "default-deny", `verdict=${r.body.verdict}`);
      assert(r.body.resource === "/api/mypacks", `resource=${r.body.resource}`);
      assert(r.body.action === "create", `action=${r.body.action}`);
      return `status=403 code=RBAC_DENIED resource=/api/mypacks action=create`;
    });

    await check("写路由中间件接受合法短票（命中 allow 后触达 handler）", async () => {
      const id = `entry-check-mypacks-${process.pid}-${randomUUID().slice(0, 8)}`;
      const created = await jsonFetch(base, "/api/rbac/policies", {
        method: "POST",
        body: {
          id,
          principal: { kind: "agent", id: "entry-agent" },
          resource: "/api/mypacks",
          actions: ["create"],
          effect: "allow",
          mode: "enforce",
        },
      });
      assert(created.status === 201, `policy create status=${created.status} body=${created.text.slice(0, 200)}`);
      policyIds.push(id);
      const r = await jsonFetch(base, "/api/mypacks", {
        method: "POST",
        headers: { "x-rbac-identity": agentToken },
        body: {},
      });
      assert(r.status !== 401 && r.status !== 403, `仍被鉴权拦截 status=${r.status} body=${r.text.slice(0, 200)}`);
      assert(r.headers.get("x-rbac-verdict") === "allow", `x-rbac-verdict=${r.headers.get("x-rbac-verdict")}`);
      return `status=${r.status} verdict=allow`;
    });

    await check("签票动作在 rbac_decisions 留审计记录", async () => {
      const r = await jsonFetch(base, "/api/rbac/decisions?principal=entry-agent&limit=50");
      assert(r.status === 200, `status=${r.status} body=${r.text.slice(0, 200)}`);
      const rows = r.body.decisions || [];
      const signed = rows.find((d) => d.channel === "rbac-entry-issuer" && d.resource === "identity:rbac");
      assert(signed, `未找到 rbac-entry-issuer 审计行：${JSON.stringify(rows.slice(0, 2))}`);
      assert(signed.action === "call", `action=${signed.action}`);
      assert(String(signed.reason || "").startsWith("entry-issuer:"), `reason=${signed.reason}`);
      return `decisions=${rows.length} reason=${signed.reason}`;
    });

    await check("default-deny 裁决与签票审计落 rbac_decisions 三类 row", async () => {
      let rows = [];
      let want = null;
      for (let i = 0; i < 20; i++) {
        const r = await jsonFetch(base, `/api/rbac/decisions?principal=${encodeURIComponent(probeId)}&limit=50`);
        assert(r.status === 200, `status=${r.status} body=${r.text.slice(0, 200)}`);
        rows = r.body.decisions || [];
        const signed = rows.find((d) => d.channel === "rbac-entry-issuer" && d.resource === "identity:rbac" && d.action === "call");
        const probe = rows.find((d) => d.resource === "api:prod-rbac-probe/read" && d.action === "read");
        const mypacks = rows.find((d) => d.channel === "facet-api" && d.resource === "/api/mypacks" && d.action === "create");
        if (signed && probe && mypacks) {
          want = { signed, probe, mypacks };
          break;
        }
        await sleep(200);
      }
      assert(want, `rbac_decisions 缺 default-deny/签票审计 row：${JSON.stringify(rows.slice(0, 6))}`);
      assert(want.signed.verdict === "allow" && want.signed.decision === true, `identity:rbac=${want.signed.verdict}/${want.signed.decision}`);
      assert(want.probe.verdict === "default-deny" && want.probe.decision === false, `api:prod-rbac-probe/read=${want.probe.verdict}/${want.probe.decision}`);
      assert(want.mypacks.verdict === "default-deny" && want.mypacks.decision === false, `/api/mypacks=${want.mypacks.verdict}/${want.mypacks.decision}`);
      return `identity:rbac allow / api:prod-rbac-probe/read default-deny / /api/mypacks create default-deny (${rows.length} rows)`;
    });

    await check("人类会话在严格模式下继续可读策略/设置", async () => {
      const r = await jsonFetch(base, "/api/rbac/policies");
      assert(r.status === 200, `status=${r.status}`);
      const s = await jsonFetch(base, "/api/rbac/settings");
      assert(s.status === 200 && s.body.identity?.require === true, `settings status=${s.status}`);
      return "human-session-ok";
    });
  } finally {
    for (const id of policyIds.reverse()) {
      try {
        await jsonFetch(base, `/api/rbac/policies/${encodeURIComponent(id)}`, { method: "DELETE" });
      } catch {
        // best effort cleanup
      }
    }
    try {
      child.kill("SIGTERM");
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        sleep(5000).then(() => child.kill("SIGKILL")),
      ]);
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {}
    }
    try {
      rmSync(dataRoot, { recursive: true, force: true });
    } catch {}
  }

  console.log(`ENTRY_IDENTITY_CHECK ok=${pass} fail=${fail} total=${pass + fail}`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`ENTRY_IDENTITY_CHECK ERROR: ${e.stack || e.message}`);
  process.exitCode = 1;
});