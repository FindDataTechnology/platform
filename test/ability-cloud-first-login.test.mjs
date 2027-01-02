// 首次登录的正路：绑定码 → app token（facet 自己的配对门）→ 用这个身份调云端能力。
// Run: node --test test/ability-cloud-first-login.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";

import { createFacetPairing, registerPairingRoutes, withAppBearer } from "../facet/pairing.js";
import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { createAbilityWakeExecutor } from "../lib/ability-wake-executor.js";
import { createWorkerWakeRunner } from "../lib/ability-worker-runner.js";
import { createAbilityCloudClient, loadOrCreateDeviceKey } from "../lib/ability-cloud-client.js";

const WORKER = path.resolve(import.meta.dirname, "../scripts/ability-worker-reference.mjs");
const ABILITY = { id: "phone-farm", version: "1.2.0", digest: "sha256:phone1" };
const EMAIL = "buyer@example.com";

test("绑定码换平台身份后，这台机器能真调云端能力（同一条链，不需要手工造 token）", async () => {
  const dataRoot = mkdtempSync(path.join(tmpdir(), "facet-pairing-"));
  const pairing = createFacetPairing({ dataRoot, tokenSecret: "pairing-token-secret-for-test" });
  const store = createMemoryCloudAccessStore();
  const runner = createWorkerWakeRunner({ script: WORKER, spawn });
  const wake = createAbilityWakeExecutor({ runner, policy: { idleReleaseSeconds: 30, warmHoldSeconds: 0 } });

  const app = express();
  app.use(express.json());
  // 与 facet/index.js 同一条身份链：会话/代理在前，Bearer app token 兜底。
  const resolveUser = withAppBearer(() => null, pairing.appAuth);
  registerPairingRoutes(app, {
    appAuth: pairing.appAuth,
    mpBindings: pairing.bindings,
    resolveUser,
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "Authentication required" }),
  });
  registerAbilityCloudAccessRoutes(app, { store, resolveUser, secret: "cloud-secret", wake });

  const server = createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const dir = mkdtempSync(path.join(tmpdir(), "facet-cloud-login-"));
  const deviceKey = loadOrCreateDeviceKey({ file: path.join(dir, "device-key.json") });

  try {
    // 客户在浏览器里登录后拿到的 6 位绑定码（这里由服务端自己的码池发一枚）
    const { code } = pairing.bindings.issueBindCode(EMAIL, ["creators"]);

    // ① 首登：绑定码 → app token
    const anon = createAbilityCloudClient({ baseUrl, bearer: null, deviceId: "cli:mac", deviceKey });
    const paired = await anon.pairWithCode({ code, label: "facet-cloud 首登" });
    assert.ok(paired.token, "绑定码必须换到平台身份");
    assert.equal(paired.email, EMAIL);

    // ② 同一个 token 就是云访问门的身份：能列设备、能配对、能授权
    const client = createAbilityCloudClient({ baseUrl, bearer: paired.token, deviceId: "cli:mac", deviceKey });
    const listed = await client.listDevices();
    assert.equal(listed.ok, true);
    await client.pair({ name: "cli-mac" });
    const grant = await client.setGrant({ ability: ABILITY, tools: ["echo", "count"], expiresAt: Date.now() + 3_600_000 });
    assert.deepEqual(grant.grant.tools, ["count", "echo"]);

    // ③ 真调一次：结果来自真 worker 进程
    const invoked = await client.invoke({ sessionId: "s1", ability: ABILITY, tool: "echo", args: { text: "首登之后就能用" } });
    assert.equal(invoked.result.text, "首登之后就能用");
    assert.equal(invoked.lease.coldStart, true);

    // ③b 令牌是上限：按 count 换来的令牌去调 echo，照样被拦（登录 ≠ 万能）
    const narrowed = await client.mintToken({ ability: ABILITY, tools: ["count"] });
    const blocked = await client
      .invoke({ sessionId: "s1", ability: ABILITY, tool: "echo", args: { text: "x" }, token: narrowed.token })
      .catch((e) => e);
    assert.equal(blocked.code, "ability_tool_not_granted");

    // ④ 码是一次性的：同一个码再用必须失败（不是"永久门票"）
    const replay = await anon.pairWithCode({ code }).catch((e) => e);
    assert.equal(replay.code, "ability_bind_code_invalid");

    // ⑤ 没有绑定码也没有身份时，仍然明确拒绝而不是匿名放行
    const bare = createAbilityCloudClient({ baseUrl, bearer: null, deviceId: "cli:mac", deviceKey });
    const denied = await bare.listDevices().catch((e) => e);
    assert.equal(denied.code, "ability_login_required");
  } finally {
    runner.stopAll();
    await new Promise((r) => server.close(r));
  }
});
