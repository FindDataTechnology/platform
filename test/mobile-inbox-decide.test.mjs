// Pure-rule tests for the phone inbox decide semantics (S-mobile-inbox-decide A1/A2).
//
// Pins the failures this round closed:
//   • a ruling with several options could not be steered on the native app
//     (always recommendation ?? options[0]);
//   • 409 first-resolution-wins and 403 not-owner printed as opaque status
//     strings instead of "already ruled, refreshed" / "read-only";
//   • a card with no executable action rendered an empty button row instead of
//     a read-only reason.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  MOBILE_INBOX_CLIENTS,
  MOBILE_INBOX_CORE_REL,
  evaluateMobileInbox,
} from "../scripts/mobile-parity-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

async function loadKernel() {
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-inbox-decide-"));
  // `import type { … } from "./inbox"` is erased by Node's type stripping, so
  // the single file resolves with no relative-import rewrite.
  writeFileSync(path.join(dir, "inbox-decide.mts"), read(MOBILE_INBOX_CORE_REL));
  return import(pathToFileURL(path.join(dir, "inbox-decide.mts")).href);
}

const m = await loadKernel();

const realInputs = () => {
  const clients = {};
  for (const [client, decl] of Object.entries(MOBILE_INBOX_CLIENTS)) clients[client] = read(decl.file);
  return { coreSource: read(MOBILE_INBOX_CORE_REL), clients, strayFiles: [] };
};

test("choice precedence: user pick > server recommendation > first option > empty", () => {
  const item = { recommendation: "rec", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] };
  assert.equal(m.resolveInboxChoice(item, "b"), "b");
  assert.equal(m.resolveInboxChoice(item), "rec");
  assert.equal(m.resolveInboxChoice(item, undefined), "rec");
  assert.equal(m.resolveInboxChoice({ options: [{ value: "a", label: "A" }] }), "a");
  assert.equal(m.resolveInboxChoice({}), "");
  assert.equal(m.resolveInboxChoice(item, null), "rec");
});

test("action body: approve/amend carry the resolved choice, other ops post {}", () => {
  const item = { recommendation: "rec", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] };
  assert.deepEqual(m.inboxActionBody(item, { op: "approve" }, "b"), { choice: "b" });
  assert.deepEqual(m.inboxActionBody(item, { op: "approve" }), { choice: "rec" });
  assert.deepEqual(m.inboxActionBody(item, { op: "amend" }, "a"), { choice: "a" });
  assert.deepEqual(m.inboxActionBody(item, { op: "reject" }, "b"), {});
  assert.deepEqual(m.inboxActionBody(item, { op: "reopen" }, "b"), {});
  assert.deepEqual(m.inboxActionBody(item, { op: "evaluate" }), {});
  // A selected option must never leak into a reject/reopen body.
  assert.equal("choice" in m.inboxActionBody(item, { op: "reject" }, "b"), false);
});

test("failure classification: 409 conflict, 403 forbidden, 404 gone, everything else error", () => {
  assert.deepEqual(m.classifyInboxFailure(409, { error: "first resolution wins — another decision just landed" }), {
    kind: "conflict",
    detail: "first resolution wins — another decision just landed",
  });
  assert.deepEqual(m.classifyInboxFailure(409, null), { kind: "conflict", detail: "HTTP 409" });
  assert.deepEqual(m.classifyInboxFailure(403, { error: "not owner" }), { kind: "forbidden", detail: "not owner" });
  assert.deepEqual(m.classifyInboxFailure(403, {}), { kind: "forbidden", detail: "HTTP 403" });
  assert.deepEqual(m.classifyInboxFailure(404, { error: "gone" }), { kind: "not_found", detail: "gone" });
  assert.deepEqual(m.classifyInboxFailure(500, { error: "boom" }), { kind: "error", detail: "boom" });
  assert.deepEqual(m.classifyInboxFailure(502, ""), { kind: "error", detail: "HTTP 502" });
  assert.deepEqual(m.classifyInboxFailure(400, { error: "" }), { kind: "error", detail: "HTTP 400" });
});

test("read-only cards: no executable action (evaluate is not a ruling)", () => {
  const approve = { op: "approve", label: "同意", endpoint: "/api/x", method: "POST" };
  const evaluate = { op: "evaluate", label: "重跑评测", endpoint: "/api/x", method: "POST" };
  assert.equal(m.inboxIsReadonly({ actions: [] }), true);
  assert.equal(m.inboxIsReadonly({ actions: [evaluate] }), true);
  assert.equal(m.inboxIsReadonly({ actions: [approve, evaluate] }), false);
  assert.equal(m.inboxIsReadonly({ actions: [evaluate, approve] }), false);
  assert.deepEqual(m.inboxExecutableActions({ actions: [evaluate] }), []);
  assert.equal(m.inboxExecutableActions({ actions: [approve, evaluate] }).length, 1);
});

test("parity gate passes on the real workspace: all three clients wired to the kernel", () => {
  const result = evaluateMobileInbox(realInputs());
  assert.equal(result.ok, true, result.problems.join("\n"));
  assert.equal(result.schema, "mobile-inbox-decide-parity/1");
  for (const client of ["web", "miniapp", "app"]) assert.equal(result.clients[client].wired, true, client);
});

test("parity gate turns red when the native client drops the read-only reason", () => {
  const inputs = realInputs();
  inputs.clients.app = inputs.clients.app.replace(/inboxIsReadonly\s*\(/g, "alwaysFalse(");
  const result = evaluateMobileInbox(inputs);
  assert.equal(result.ok, false);
  assert.match(result.problems.join("\n"), /app: .*inboxIsReadonly/);
});

test("parity gate turns red when a client builds choice inline again", () => {
  const inputs = realInputs();
  inputs.clients.app = `${inputs.clients.app}\nconst legacy = () => { body.choice = item.recommendation ?? item.options?.[0]?.value; };`;
  const result = evaluateMobileInbox(inputs);
  assert.equal(result.ok, false);
  assert.match(result.problems.join("\n"), /app: .*自己拼 choice/);
  const inputs2 = realInputs();
  inputs2.clients.web = inputs2.clients.web.replace(/inboxActionBody\s*\(/g, "rawBody(");
  const r2 = evaluateMobileInbox(inputs2);
  assert.equal(r2.ok, false);
  assert.match(r2.problems.join("\n"), /web: 没有调用 inboxActionBody/);
});

test("parity gate turns red on a stray per-client choice rule or missing kernel export", () => {
  const inputs = realInputs();
  inputs.strayFiles = ["miniapp/src/lib/inbox-choice.ts"];
  assert.equal(evaluateMobileInbox(inputs).ok, false);
  const noCore = evaluateMobileInbox({ ...realInputs(), coreSource: "" });
  assert.equal(noCore.ok, false);
  assert.match(noCore.problems.join("\n"), /待办拍板内核缺失/);
  const missingExport = evaluateMobileInbox({
    ...realInputs(),
    coreSource: read(MOBILE_INBOX_CORE_REL).replace(/export function inboxIsReadonly/, "function inboxIsReadonly"),
  });
  assert.equal(missingExport.ok, false);
  assert.match(missingExport.problems.join("\n"), /内核不再导出 inboxIsReadonly/);
});
