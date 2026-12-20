// fix-cron-prompt-placeholder-validation — an unknown `{{…}}` in a task prompt
// is a DETERMINISTIC failure: the runtime expands only provider/model (dsh) and
// fleetContext/fleetEdgeContext (cron pre-turn seam), so anything else dies
// every fire with "malformed prompt variable reference". Live: one task failed
// 25 times since 2026-11-17 on `{{PACK_ID:<slug>}}`, and the failure text rode
// hand-off/fanout into downstream prompts.
//
// RED before the gate: `addJob` accepted `{{PACK_ID:…}}` (only checked
// non-empty). GREEN: write faces reject it with a 400-shaped error naming it;
// relayed text is escaped literally so it can never re-arm the failure.
//
//   node --test scripts/test-cron-prompt-placeholders.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

// Isolate cron storage before the module freezes its paths at load.
process.env.CRON_STORAGE_PATH = fs.mkdtempSync(path.join(os.tmpdir(), "cron-prompt-ph-"));

const cron = await import(path.join(here, "../cron.js"));
const { unknownPromptPlaceholders, escapePromptPlaceholders } = await import(
  path.join(here, "../server/prompt-placeholders.js")
);
const { igniteFleetEdges } = await import(path.join(here, "../server/fleet-handoffs.js"));
const { parseFleetTemplate } = await import(path.join(here, "../server/fleet-template.js"));
const { validateFleetDraft } = await import(path.join(here, "../server/fleet-architect.js"));

await cron.initCron({
  broadcast: () => {},
  runJobTurn: () => Promise.resolve({ ok: true }),
  isBusy: () => false,
});
test.after(() => {
  try { cron.shutdown(); } catch { /* already down */ }
});

const schedule = { interval: { number: 1, unit: "day" } };

// ── the predicate ───────────────────────────────────────────────────────────

test("only the runtime-known variables pass; every other `{{…}}` is named", () => {
  assert.deepEqual(
    unknownPromptPlaceholders("{{provider}} {{model}} {{fleetContext}} {{fleetEdgeContext}}"),
    [],
  );
  assert.deepEqual(unknownPromptPlaceholders("a {{PACK_ID:x}} b {{cwd}}"), ["{{PACK_ID:x}}", "{{cwd}}"]);
  assert.deepEqual(unknownPromptPlaceholders("no placeholders"), []);
});

// ── write face: addJob (create) ─────────────────────────────────────────────

test("RED→GREEN: addJob rejects the live `{{PACK_ID:<slug>}}` prompt, naming it", async () => {
  await assert.rejects(
    () => cron.addJob({ prompt: "调用 {{PACK_ID:<slug>}} 完成本轮", ...schedule }),
    (err) => /unknown placeholder/.test(err.message) && err.message.includes("{{PACK_ID:<slug>}}"),
  );
});

test("addJob names every unknown placeholder in one refusal", async () => {
  await assert.rejects(
    () => cron.addJob({ prompt: "{{PACK_ID:x}} and {{cwd}}", ...schedule }),
    (err) => err.message.includes("{{PACK_ID:x}}") && err.message.includes("{{cwd}}"),
  );
});

test("addJob accepts whitelisted placeholders", async () => {
  const job = await cron.addJob({ prompt: "summary for {{model}} via {{provider}} {{fleetContext}}", ...schedule });
  assert.equal(job.prompt, "summary for {{model}} via {{provider}} {{fleetContext}}");
});

test("tool posts are JSON arguments, never interpolated — a `{{…}}` inside is allowed", async () => {
  const job = await cron.addJob({
    prompt: '{"query":"{{literal}}"}',
    tool: "websearch::web_search",
    ...schedule,
  });
  assert.equal(job.prompt, '{"query":"{{literal}}"}');
});

// ── write face: updateJob (edit) ────────────────────────────────────────────

test("updateJob rejects a bad placeholder edit and leaves the live record untouched", async () => {
  const job = await cron.addJob({ prompt: "healthy prompt", ...schedule });
  await assert.rejects(
    () => cron.updateJob(job.id, { prompt: "now with {{cwd}}" }),
    (err) => /unknown placeholder/.test(err.message) && err.message.includes("{{cwd}}"),
  );
  assert.equal(cron.getJob(job.id).prompt, "healthy prompt", "rejected edit must not mutate the record");
});

// ── fleet template write face ───────────────────────────────────────────────

function manifestWithTemplate(promptTemplate) {
  return {
    fleet: {
      name: "模板舰队",
      members: [
        {
          ref: "a",
          title: "岗位",
          target: { kind: "existing-persona", id: "persona-a" },
          cadence: { cron: "0 9 * * *", promptTemplate },
        },
      ],
    },
  };
}

test("fleet template refuses an unknown `{{…}}` in cadence.promptTemplate", () => {
  const bad = parseFleetTemplate(manifestWithTemplate("开工 {{PACK_ID:x}}"));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /unknown placeholder \{\{PACK_ID:x\}\}/);
  assert.equal(parseFleetTemplate(manifestWithTemplate("开工 {{fleetContext}}")).ok, true);
});

test("fleet architect draft refuses an unknown `{{…}}` in a cadence before apply", () => {
  const db = { findPostByTarget: () => null };
  const resolver = () => ({ alive: true, label: "persona-a", clusterName: null });
  const draft = (promptTemplate) => ({
    mode: "create",
    fleet: { name: "架构舰队" },
    members: [
      { op: "add", title: "岗位", targetKind: "persona", targetId: "persona-a", cadence: { cron: "0 9 * * *", promptTemplate } },
    ],
  });
  const bad = validateFleetDraft(db, draft("开工 {{PACK_ID:x}}"), { resolver });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => /unknown placeholder .*\{\{PACK_ID:x\}\}/.test(e.error)));
  assert.equal(validateFleetDraft(db, draft("开工 {{fleetContext}}"), { resolver }).ok, true);
});

// ── hand-off / fanout relay ─────────────────────────────────────────────────

test("handoff relays a failed turn without letting its `{{…}}` reach the downstream prompt", async () => {
  const captured = [];
  const db = {
    getFleet: () => ({ id: "f1", name: "F", state: "running", orchestration: { edges: [{ kind: "handoff", from: "m1", to: "m2" }] } }),
    getMember: (id) =>
      id === "m1"
        ? { id: "m1", fleetId: "f1", title: "上家", targetKind: "persona", targetId: "p1" }
        : { id: "m2", fleetId: "f1", title: "下家", targetKind: "persona", targetId: "p2" },
    appendTurnEvent: () => {},
  };
  const engine = {
    allRecords: () => [],
    createManualTask: (spec) => {
      captured.push(spec);
      return { id: "task-downstream" };
    },
  };
  const job = { id: "j1", origin: { fleet: { fleetId: "f1", memberId: "m1", depth: 0 } } };
  const out = { ok: false, error: 'malformed prompt variable reference "{{PACK_ID:<slug>}}" order failed' };

  const dispatched = await igniteFleetEdges({ db, engine, job, out, resolveTarget: () => ({ alive: true }) });

  assert.equal(dispatched.length, 1);
  assert.ok(captured[0].prompt.includes("{{fleetEdgeContext}}"), "the intentional placeholder still rides");
  assert.ok(!captured[0].prompt.includes("{{PACK_ID"), "the relayed failure text must not carry a live placeholder");
  assert.ok(captured[0].prompt.includes("order failed"), "the words are relayed, only the braces are escaped");
});

test("escapePromptPlaceholders breaks pairing without dropping the text", () => {
  const escaped = escapePromptPlaceholders('x {{PACK_ID:a}} y');
  assert.ok(!escaped.includes("{{"));
  assert.ok(escaped.includes("PACK_ID:a"));
});
