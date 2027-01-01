// 检索凭据按面分权（product-blueprints/serious-text.yaml us-st-credential-scope）。
import test from "node:test";
import assert from "node:assert/strict";
import {
  CredentialScopeError,
  FACES,
  FACE_LABELS,
  FACE_MISMATCH_LABEL,
  REJECTION_REASONS,
  REVOKED_LABEL,
  UNKNOWN_CREDENTIAL_LABEL,
  authenticateCredential,
  createCredentialStore,
  fingerprintToken,
  issueCredential,
  listCredentials,
  listRejectionEvents,
  normalizeFace,
  revokeCredential,
} from "./legal-text-credential-scope.js";

function deterministicStore() {
  let seq = 0;
  const store = createCredentialStore({
    tokenFactory: (face) => `ltc_${face}_test_${++seq}`,
  });
  return store;
}

test("normalizeFace：三个面与中文/网关别名归一；未知面抛 INVALID_FACE", () => {
  assert.deepEqual([...FACES], ["web", "agent", "preset"]);
  assert.equal(normalizeFace("web"), "web");
  assert.equal(normalizeFace("网页"), "web");
  assert.equal(normalizeFace(" Web "), "web");
  assert.equal(normalizeFace("agent"), "agent");
  assert.equal(normalizeFace("agent面"), "agent");
  assert.equal(normalizeFace("gateway_mcp"), "agent");
  assert.equal(normalizeFace("MCP"), "agent");
  assert.equal(normalizeFace("预设"), "preset");
  assert.equal(normalizeFace("Preset"), "preset");
  assert.equal(FACE_LABELS.web, "网页");
  assert.equal(FACE_LABELS.agent, "agent");
  assert.equal(FACE_LABELS.preset, "预设");

  assert.throws(
    () => normalizeFace("desktop"),
    (err) => err instanceof CredentialScopeError && err.code === "INVALID_FACE" && err.allowed.join(",") === "web,agent,preset",
  );
  assert.throws(
    () => normalizeFace(""),
    (err) => err instanceof CredentialScopeError && err.code === "INVALID_FACE",
  );
});

test("issueCredential：三个面各自独立凭据，token 只在签发时返回、列表不泄露明文", () => {
  const store = deterministicStore();
  const at = "2026-12-28T10:00:00.000Z";
  const web = issueCredential(store, { face: "网页", owner: "ops@lex", label: "网页检索", at });
  const agent = issueCredential(store, { face: "agent", owner: "ops@lex", at });
  const preset = issueCredential(store, { face: "preset", owner: "ops@lex", at });

  assert.equal(web.status, 201);
  assert.equal(web.ok, true);
  assert.equal(web.credential.face, "web");
  assert.equal(web.credential.face_label, "网页");
  assert.equal(web.credential.label, "网页检索");
  assert.equal(web.credential.owner, "ops@lex");
  assert.equal(web.credential.status, "active");
  assert.equal(web.credential.active, true);
  assert.equal(web.credential.issued_at, at);
  assert.equal(agent.credential.label, "agent检索凭据");
  assert.equal(preset.credential.label, "预设检索凭据");

  assert.equal(new Set([web.token, agent.token, preset.token]).size, 3, "三面凭据 token 必须互不相同");
  assert.equal(new Set([web.credential.id, agent.credential.id, preset.credential.id]).size, 3);
  assert.equal(web.credential.token, undefined, "投影不得带 token");
  assert.equal(web.credential.fingerprint, fingerprintToken(web.token));

  const listed = listCredentials(store);
  assert.equal(listed.total, 3);
  assert.equal(listed.credentials.length, 3);
  assert.equal(JSON.stringify(listed).includes(web.token), false, "列表泄露了 token 明文");
  assert.equal(JSON.stringify(listed).includes("ltc_"), false);
});

test("吊销即时生效：吊销时刻起同一张 agent 凭据的下一次调用立刻 401 CREDENTIAL_REVOKED", () => {
  const store = deterministicStore();
  const agent = issueCredential(store, { face: "agent", owner: "ops", at: "2026-12-28T10:00:00.000Z" });

  const before = authenticateCredential(store, {
    token: agent.token,
    face: "agent",
    actor: "agent-runner",
    at: "2026-12-28T10:00:00.000Z",
  });
  assert.equal(before.ok, true);
  assert.equal(before.status, 200);
  assert.equal(before.authenticated, true);
  assert.equal(before.credential.use_count, 1);
  assert.equal(before.credential.last_used_at, "2026-12-28T10:00:00.000Z");

  const revoked = revokeCredential(store, {
    id: agent.credential.id,
    by: "ops@lex",
    reason: "凭据泄漏",
    at: "2026-12-28T10:05:00.000Z",
  });
  assert.equal(revoked.ok, true);
  assert.equal(revoked.revoked, true);
  assert.equal(revoked.already_revoked, false);
  assert.equal(revoked.credential.status, "revoked");
  assert.equal(revoked.credential.active, false);
  assert.equal(revoked.credential.revoked_at, "2026-12-28T10:05:00.000Z");
  assert.equal(revoked.credential.revoked_by, "ops@lex");
  assert.equal(revoked.credential.revoke_reason, "凭据泄漏");

  // 与吊销同一时间戳的下一次调用就必须被拒（无缓存、无宽限窗口）
  const denied = authenticateCredential(store, {
    token: agent.token,
    face: "agent",
    actor: "agent-runner",
    at: "2026-12-28T10:05:00.000Z",
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 401);
  assert.equal(denied.authenticated, false);
  assert.equal(denied.error.code, "CREDENTIAL_REVOKED");
  assert.equal(denied.error.label, REVOKED_LABEL);
  assert.match(denied.error.message, /吊销/);
  assert.equal(denied.rejection.reason, REJECTION_REASONS.REVOKED);

  // 被拒调用不计用量
  const after = listCredentials(store, { face: "agent" }).credentials[0];
  assert.equal(after.use_count, 1);
  assert.equal(after.last_used_at, "2026-12-28T10:00:00.000Z");
});

test("吊销 agent 面凭据不影响网页与预设面，也不影响同面其他凭据", () => {
  const store = deterministicStore();
  const at = "2026-12-28T10:00:00.000Z";
  const web = issueCredential(store, { face: "web", at });
  const agent = issueCredential(store, { face: "agent", at });
  const preset = issueCredential(store, { face: "preset", at });
  const agentBackup = issueCredential(store, { face: "agent", label: "agent 轮换备用", at });

  revokeCredential(store, { token: agent.token, by: "ops", at: "2026-12-28T10:06:00.000Z" });

  for (const [face, issued, actor] of [
    ["web", web, "web-user"],
    ["preset", preset, "preset-runner"],
    ["agent", agentBackup, "agent-runner-2"],
  ]) {
    const res = authenticateCredential(store, { token: issued.token, face, actor, at: "2026-12-28T10:06:00.000Z" });
    assert.equal(res.ok, true, `${face} 面不应受 agent 凭据吊销影响：${JSON.stringify(res.error ?? {})}`);
    assert.equal(res.status, 200);
  }

  const denied = authenticateCredential(store, {
    token: agent.token,
    face: "agent",
    actor: "agent-runner",
    at: "2026-12-28T10:06:00.000Z",
  });
  assert.equal(denied.status, 401);
  assert.equal(denied.error.code, "CREDENTIAL_REVOKED");

  const revokedIds = listCredentials(store).credentials.filter((c) => c.status === "revoked").map((c) => c.id);
  assert.deepEqual(revokedIds, [agent.credential.id], "只应吊销目标凭据");
});

test("复用已吊销凭据：明确拒绝且拒绝事件可查（谁在何时用了吊销凭据）", () => {
  const store = deterministicStore();
  const agent = issueCredential(store, { face: "agent", owner: "ops", at: "2026-12-28T11:00:00.000Z" });
  revokeCredential(store, {
    id: agent.credential.id,
    by: "ops",
    reason: "轮换",
    at: "2026-12-28T11:05:00.000Z",
  });

  const reuseAt = "2026-12-28T11:06:30.000Z";
  const reuse = authenticateCredential(store, {
    token: agent.token,
    face: "agent",
    actor: "agent-runner@host-a",
    at: reuseAt,
  });
  assert.equal(reuse.ok, false);
  assert.equal(reuse.status, 401);
  assert.equal(reuse.error.code, "CREDENTIAL_REVOKED");
  assert.match(reuse.error.message, /吊销/);
  assert.equal(reuse.rejection.actor, "agent-runner@host-a");
  assert.equal(reuse.rejection.at, reuseAt);

  const second = authenticateCredential(store, {
    token: agent.token,
    face: "agent",
    actor: "agent-runner@host-b",
    at: "2026-12-28T11:07:00.000Z",
  });
  assert.equal(second.status, 401);

  const byCred = listRejectionEvents(store, { credential_id: agent.credential.id });
  assert.equal(byCred.total, 2);
  const first = byCred.events[0];
  assert.equal(first.id, "rej_0001");
  assert.equal(first.actor, "agent-runner@host-a");
  assert.equal(first.at, reuseAt);
  assert.equal(first.reason, REJECTION_REASONS.REVOKED);
  assert.equal(first.credential_id, agent.credential.id);
  assert.equal(first.face, "agent");
  assert.equal(first.face_label, "agent");
  assert.equal(first.revoked_at, "2026-12-28T11:05:00.000Z");
  assert.equal(first.revoked_by, "ops");
  assert.equal(JSON.stringify(byCred).includes(agent.token), false, "拒绝事件不得落 token 明文");
  assert.equal(byCred.events[1].actor, "agent-runner@host-b");

  // 按「谁 + 时间窗」查
  const byWho = listRejectionEvents(store, {
    actor: "agent-runner@host-a",
    since: "2026-12-28T11:05:30.000Z",
    until: "2026-12-28T11:06:45.000Z",
  });
  assert.equal(byWho.total, 1);
  assert.equal(byWho.events[0].actor, "agent-runner@host-a");
  assert.equal(byWho.events[0].at, reuseAt);

  assert.equal(listRejectionEvents(store, { face: "web" }).total, 0);
  assert.equal(listRejectionEvents(store, { reason: "revoked" }).total, 2);
  assert.equal(listRejectionEvents(store, { credential: agent.token }).total, 2);
  assert.equal(listRejectionEvents(store, { since: "2026-12-28T11:07:00.000Z" }).total, 1);
});

test("面不符与未知凭据：都被 401 拒绝、拒绝事件可查且不落 token 明文", () => {
  const store = deterministicStore();
  const web = issueCredential(store, { face: "web", at: "2026-12-28T12:00:00.000Z" });

  const mismatch = authenticateCredential(store, {
    token: web.token,
    face: "agent",
    actor: "agent-runner",
    at: "2026-12-28T12:00:00.000Z",
  });
  assert.equal(mismatch.status, 401);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.error.code, "CREDENTIAL_FACE_MISMATCH");
  assert.equal(mismatch.error.label, FACE_MISMATCH_LABEL);
  assert.equal(mismatch.rejection.reason, REJECTION_REASONS.FACE_MISMATCH);
  assert.equal(mismatch.rejection.credential_id, web.credential.id);
  assert.equal(mismatch.rejection.face, "web");
  assert.equal(mismatch.rejection.attempted_face, "agent");

  // 面不符被拒不影响 web 面本身
  const stillOk = authenticateCredential(store, {
    token: web.token,
    face: "web",
    actor: "web-user",
    at: "2026-12-28T12:00:01.000Z",
  });
  assert.equal(stillOk.status, 200);

  const bogus = "ltc_agent_never_issued";
  const unknown = authenticateCredential(store, {
    token: bogus,
    face: "agent",
    actor: "scanner",
    at: "2026-12-28T12:01:00.000Z",
  });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.error.code, "CREDENTIAL_UNKNOWN");
  assert.equal(unknown.error.label, UNKNOWN_CREDENTIAL_LABEL);
  const fp = fingerprintToken(bogus);
  const byFp = listRejectionEvents(store, { fingerprint: fp });
  assert.equal(byFp.total, 1);
  assert.equal(byFp.events[0].actor, "scanner");
  assert.equal(byFp.events[0].credential_id, null);
  assert.equal(byFp.events[0].attempted_face, "agent");
  assert.equal(JSON.stringify(byFp).includes(bogus), false, "拒绝事件不得落 token 明文");

  // 缺凭据 → 401 CREDENTIAL_MISSING，且不产生拒绝事件（无凭据可归因）
  const missing = authenticateCredential(store, {
    face: "agent",
    actor: "agent-runner",
    at: "2026-12-28T12:02:00.000Z",
  });
  assert.equal(missing.status, 401);
  assert.equal(missing.error.code, "CREDENTIAL_MISSING");
  assert.equal(missing.rejection, null);
  assert.equal(listRejectionEvents(store).total, 2);

  // 非法面走调用方错误（抛 INVALID_FACE），不是 401
  assert.throws(
    () => authenticateCredential(store, { token: web.token, face: "desktop" }),
    (err) => err instanceof CredentialScopeError && err.code === "INVALID_FACE",
  );
});

test("revokeCredential：缺标识 INVALID_INPUT、未知凭据 CREDENTIAL_NOT_FOUND、重复吊销幂等且保留首次信息", () => {
  const store = deterministicStore();
  assert.throws(
    () => revokeCredential(store, {}),
    (err) => err instanceof CredentialScopeError && err.code === "INVALID_INPUT",
  );
  assert.throws(
    () => revokeCredential(store, { id: "cred_ghost_999" }),
    (err) => err instanceof CredentialScopeError && err.code === "CREDENTIAL_NOT_FOUND",
  );

  const agent = issueCredential(store, { face: "agent", at: "2026-12-28T13:00:00.000Z" });
  const first = revokeCredential(store, {
    id: agent.credential.id,
    by: "ops",
    reason: "首次",
    at: "2026-12-28T13:01:00.000Z",
  });
  assert.equal(first.already_revoked, false);
  const again = revokeCredential(store, {
    token: agent.token,
    by: "other",
    reason: "再次",
    at: "2026-12-28T13:09:00.000Z",
  });
  assert.equal(again.already_revoked, true);
  assert.equal(again.revoked, true);
  assert.equal(again.credential.revoked_at, "2026-12-28T13:01:00.000Z");
  assert.equal(again.credential.revoked_by, "ops");
  assert.equal(again.credential.revoke_reason, "首次");
});

test("listCredentials 按面/状态/持有人过滤；未知状态 INVALID_FILTER、未知面 INVALID_FACE", () => {
  const store = deterministicStore();
  const web = issueCredential(store, { face: "web", owner: "ops-a", at: "2026-12-28T14:00:00.000Z" });
  issueCredential(store, { face: "agent", owner: "ops-b", at: "2026-12-28T14:00:00.000Z" });
  revokeCredential(store, { id: web.credential.id, at: "2026-12-28T14:01:00.000Z" });

  assert.equal(listCredentials(store, { face: "web" }).total, 1);
  assert.equal(listCredentials(store, { status: "revoked" }).total, 1);
  assert.equal(listCredentials(store, { status: "active" }).total, 1);
  assert.equal(listCredentials(store, { owner: "ops-b" }).total, 1);
  assert.equal(listCredentials(store, { owner: "ops-a" }).credentials[0].active, false);
  assert.throws(
    () => listCredentials(store, { status: "expired" }),
    (err) => err instanceof CredentialScopeError && err.code === "INVALID_FILTER",
  );
  assert.throws(
    () => listCredentials(store, { face: "desktop" }),
    (err) => err instanceof CredentialScopeError && err.code === "INVALID_FACE",
  );
});

test("默认时钟与 token 生成：不注入也能签发/鉴权/吊销，token 唯一且带面前缀", () => {
  const store = createCredentialStore();
  const a = issueCredential(store, { face: "agent" });
  const b = issueCredential(store, { face: "agent" });
  assert.ok(a.token.startsWith("ltc_agent_"));
  assert.notEqual(a.token, b.token);
  assert.equal(Number.isNaN(Date.parse(a.credential.issued_at)), false);

  const auth = authenticateCredential(store, { token: a.token, face: "agent", actor: "runner" });
  assert.equal(auth.status, 200);
  assert.equal(Number.isNaN(Date.parse(auth.credential.last_used_at)), false);

  revokeCredential(store, { id: a.credential.id });
  const denied = authenticateCredential(store, { token: a.token, face: "agent", actor: "runner" });
  assert.equal(denied.status, 401);
  assert.equal(denied.error.code, "CREDENTIAL_REVOKED");

  const exhausted = createCredentialStore({ tokenFactory: () => "same-token" });
  issueCredential(exhausted, { face: "web" });
  assert.throws(
    () => issueCredential(exhausted, { face: "web" }),
    (err) => err instanceof CredentialScopeError && err.code === "TOKEN_GENERATION_FAILED",
  );
});

test("未初始化存储抛 INVALID_STORE", () => {
  assert.throws(
    () => issueCredential({}, { face: "web" }),
    (err) => err instanceof CredentialScopeError && err.code === "INVALID_STORE",
  );
  assert.throws(
    () => authenticateCredential(null, { token: "x" }),
    (err) => err instanceof CredentialScopeError && err.code === "INVALID_STORE",
  );
});