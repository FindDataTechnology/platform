// CLI E2E: `facet capability revisions|approve|reject|apply|autoapply` over a
// real seeded work book + temp packs dir + revision ledger under --root.
//
// Run: node --test facet/cli/capability-revisions-cli.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../../packages/facet-kernel/src/work-store.js";
import { createWorkEngine } from "../../packages/facet-kernel/src/work.js";
import { capabilityAtomsFromManifest, resolveCapabilitySet } from "../../packages/facet-kernel/src/capability-assembly.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const T0 = Date.parse("2026-12-25T00:00:00.000Z");
const MIN = 60_000;

const MANIFEST = {
  id: "demo-pack",
  name: "demo-pack",
  skills: [{ name: "alpha", description: "甲技能" }, { name: "unused", description: "没被用到的技能" }],
  capabilities: [
    { id: "alpha", kind: "skill", ref: "alpha", summary: "甲：目标对齐", triggers: ["新需求"], cost: 300 },
    { id: "idle", kind: "skill", ref: "unused", summary: "闲置能力", triggers: ["永远匹配不到的词"], cost: 100 },
  ],
};

function lastJson(text) {
  const lines = String(text || "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch { /* keep scanning */ }
  }
  throw new Error(`expected a JSON line, got: ${text}`);
}

function runCapability(args, env = {}) {
  const merged = { ...process.env, ...env };
  for (const k of [
    "FACET_PACKS_DIR",
    "FACET_WORK_STORE_URL",
    "FACET_WORK_STORE_BACKEND",
    "FACET_WORK_SPACE",
    "FACET_PROFILES_DIR",
    "FACET_CAPABILITY_REVISIONS_FILE",
    "FACET_ROOT",
  ]) {
    if (!(k in env)) delete merged[k];
  }
  if (!("FACET_WORK_STORE_BACKEND" in env)) merged.FACET_WORK_STORE_BACKEND = "sqlite";
  const res = spawnSync(process.execPath, [CLI, "capability", ...args], { cwd: REPO_ROOT, env: merged, encoding: "utf8", timeout: 60_000 });
  let json = null;
  try {
    json = lastJson(res.status === 0 ? res.stdout : res.stderr || res.stdout);
  } catch { /* leave null */ }
  return { res, json };
}

function card(id, prompt, extra = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    ...extra,
  };
}

async function seed({ root, packs }) {
  const atoms = capabilityAtomsFromManifest(MANIFEST);
  const snapshot = resolveCapabilitySet({ goal: "来了一个新需求", catalog: atoms });
  const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  const executor = {
    name: "scripted",
    kind: "tool",
    capabilities: [],
    async execute(task) {
      const prompt = String(task?.card?.input?.prompt ?? "");
      if (prompt.startsWith("fail")) {
        return { success: false, output: "acceptance failed", facts: {}, usage: { provider: "p", model: "m", tokensIn: 300, tokensOut: 100, costUsd: 0.01 } };
      }
      return { success: true, output: "done", facts: {}, usage: { provider: "p", model: "m", tokensIn: 80, tokensOut: 20, costUsd: 0.01 } };
    },
  };
  const engine = createWorkEngine({ store, holder: "A", space: "default", executors: [executor] });
  for (let i = 0; i < 3; i += 1) engine.declare(card(`fail-${i}`, "fail please", { capabilitySet: snapshot }), { now: T0 });
  for (let i = 0; i < 2; i += 1) {
    engine.declare(card(`unknown-${i}`, "pass but judged", { capabilitySet: snapshot, acceptance: [{ id: "judged", kind: "llm-judged", rubric: "做得好" }] }), { now: T0 });
  }
  for (let i = 0; i < 5; i += 1) {
    const out = await engine.tick(T0 + (i + 1) * MIN);
    assert.equal(out.ok, true, JSON.stringify(out));
  }
  store.close?.();
}

test("CLI revision lifecycle: propose → approve (independent review) → apply → revisions; failures are structured", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-rev-cli-"));
  const packs = path.join(root, "packs");
  const packDir = path.join(packs, "demo-pack");
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(packDir, "skills", "unused"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "skills", "alpha", "SKILL.md"), "x".repeat(1200));
  fs.writeFileSync(path.join(packDir, "skills", "unused", "SKILL.md"), "y".repeat(400));
  const manifestPath = path.join(packDir, "manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(MANIFEST, null, 2));
  await seed({ root, packs });

  const propose = runCapability(["propose", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(propose.res.status, 0, propose.res.stderr || propose.res.stdout);
  const drafts = propose.json.proposals.proposals;
  const reviseId = "prop:capability-manifest:demo-pack:alpha:revise-capability";
  const verifyId = "prop:verification-system:global:calibrate-acceptance";
  assert.ok(drafts.some((p) => p.id === reviseId), `missing revise draft: ${drafts.map((d) => d.id)}`);
  assert.ok(drafts.some((p) => p.id === verifyId), `missing verification draft: ${drafts.map((d) => d.id)}`);
  assert.equal(propose.json.revisions.counts.applied, 0);
  const idleId = drafts.find((p) => p.target === "resource")?.id ?? null;

  // verification-system draft requires a distinct independent reviewer
  const noReview = runCapability(["approve", verifyId, "--by", "alice", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(noReview.res.status, 1);
  assert.equal(noReview.json.error.code, "INDEPENDENT_REVIEW_REQUIRED");
  const sameReview = runCapability(["approve", verifyId, "--by", "alice", "--review-by", "alice", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(sameReview.res.status, 1);
  assert.equal(sameReview.json.error.code, "REVIEWER_MUST_DIFFER_FROM_APPROVER");
  const verifyApproved = runCapability(["approve", verifyId, "--by", "alice", "--review-by", "bob", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(verifyApproved.res.status, 0, verifyApproved.res.stderr || verifyApproved.res.stdout);
  assert.equal(verifyApproved.json.revision.status, "approved");
  assert.equal(verifyApproved.json.revision.independentReview.by, "bob");

  // revise-capability requires a structured patch at apply time
  const approved = runCapability(["approve", reviseId, "--by", "alice", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(approved.res.status, 0, approved.res.stderr || approved.res.stdout);
  const noPatch = runCapability(["apply", reviseId, "--by", "bob", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(noPatch.res.status, 1);
  assert.equal(noPatch.json.error.code, "PATCH_REQUIRED");
  const applied = runCapability([
    "apply",
    reviseId,
    "--by",
    "bob",
    "--patch",
    JSON.stringify({ summary: "甲：目标对齐（修订）", triggers: ["新需求", "目标"] }),
    "--root",
    root,
    "--space",
    "default",
    "--packs-dir",
    packs,
  ]);
  assert.equal(applied.res.status, 0, applied.res.stderr || applied.res.stdout);
  assert.equal(applied.json.revision.status, "applied");
  assert.equal(applied.json.revision.application.changes.length, 2);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.capabilities[0].summary, "甲：目标对齐（修订）");
  assert.deepEqual(manifest.capabilities[0].triggers, ["新需求", "目标"]);

  // verification-system apply records the human-authored calibration
  const verifyApplied = runCapability([
    "apply",
    verifyId,
    "--by",
    "carol",
    "--patch",
    JSON.stringify({ acceptanceGuide: "unknown 卡片补 exit-code 断言，judge 仅作兜底" }),
    "--root",
    root,
    "--space",
    "default",
    "--packs-dir",
    packs,
  ]);
  assert.equal(verifyApplied.res.status, 0, verifyApplied.res.stderr || verifyApplied.res.stdout);
  assert.equal(verifyApplied.json.revision.application.calibration.acceptanceGuide.includes("exit-code"), true);

  // ledger listing + status filter
  const listed = runCapability(["revisions", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(listed.res.status, 0, listed.res.stderr || listed.res.stdout);
  assert.equal(listed.json.count, 2);
  assert.deepEqual(listed.json.revisions.map((r) => r.status), ["applied", "applied"]);
  const approvedOnly = runCapability(["revisions", "--status", "approved", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(approvedOnly.json.count, 0);

  if (idleId) {
    const rejected = runCapability(["reject", idleId, "--by", "dave", "--reason", "暂不处理", "--root", root, "--space", "default", "--packs-dir", packs]);
    assert.equal(rejected.res.status, 0, rejected.res.stderr || rejected.res.stdout);
    assert.equal(rejected.json.revision.status, "rejected");
    assert.equal(rejected.json.revision.rejection.reason, "暂不处理");
  }

  // autoapply allowlist only accepts structured actions
  const badAllow = runCapability(["autoapply", "--by", "bot", "--allow", "calibrate-acceptance", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(badAllow.res.status, 1);
  assert.equal(badAllow.json.error.code, "INVALID_AUTO_APPLY_ALLOWLIST");
  const dry = runCapability(["autoapply", "--by", "bot", "--allow", "recalibrate-cost", "--dry-run", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(dry.res.status, 0, dry.res.stderr || dry.res.stdout);
  assert.equal(dry.json.ok, true);
  assert.equal(dry.json.dryRun, true);
  assert.equal(dry.json.applied.length, 0);
});