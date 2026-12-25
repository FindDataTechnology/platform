// ── Capability revisions (host layer, capability-revisions/1) ───────────────
//
// Lifecycle for the revision drafts produced by `proposeCapabilityRevisions`:
//
//   draft ──approve──▶ approved ──apply──▶ applied
//     │                  │
//     └──────reject──────┴──▶ rejected
//
// Drafts are still generated pure by the kernel (never written there). This
// module owns the human-approval ledger and the target-specific application:
//   · ledger: <root>/capability-revisions.json (FACET_CAPABILITY_REVISIONS_FILE
//     overrides) — audit trail of who approved/reviewed/rejected/applied what;
//   · apply: capability-manifest / resource drafts edit the pack manifest
//     (`packs/<pack>/manifest.json` capabilities[]), team-profile drafts add
//     the requested permissions to the matching role in capability-profiles/,
//     verification-system drafts record the human-authored acceptanceGuide as
//     an applied calibration (they can never be auto-approved/applied);
//   · verification-system drafts REQUIRE an independent reviewer distinct from
//     the approver before they can be applied;
//   · auto-apply is opt-in only: an explicit allowlist of structured actions
//     (recalibrate-cost / request-permission), never verification-system and
//     never patch-required actions; every auto decision records method
//     "auto-policy" and the actor.
//
// Nothing in readCapabilityLoop writes; this module is only called by explicit
// CLI commands / HTTP write routes.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { validateCapabilityDeclarations } from "../packages/facet-kernel/src/capability-assembly.js";
import { parseCapabilityProfileText, loadCapabilityProfileFile } from "./capability-profiles.js";
import { recordAppliedFiles, resolveAppliedStoreDir } from "./capability-applied-store.js";

export const CAPABILITY_REVISIONS_SCHEMA = "capability-revisions/1";
export const AUTO_APPLY_ACTIONS = Object.freeze(["recalibrate-cost", "request-permission"]);
export const REVISION_STATUSES = Object.freeze(["draft", "approved", "rejected", "applied"]);

const MANIFEST_PATCH_KEYS = Object.freeze(["triggers", "summary", "requires", "cost"]);
const PROFILE_PATCH_KEYS = Object.freeze(["profileFile", "role"]);

function revError(code, message, details) {
  return Object.assign(new Error(message), { code, ...(details && typeof details === "object" ? { details } : {}) });
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isoTimestamp(now) {
  if (typeof now === "string" && now.trim()) return new Date(now).toISOString();
  const ms = now instanceof Date ? now.getTime() : Number(now);
  return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString();
}

function cleanActor(raw, field = "by") {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) throw revError("INVALID_ACTOR", `${field} is required (non-empty actor identity)`);
  return text;
}

/** Ledger file: FACET_CAPABILITY_REVISIONS_FILE override, else <root>/capability-revisions.json. */
export function resolveRevisionsFile({ root = null, env = process.env } = {}) {
  const fromEnv = typeof env?.FACET_CAPABILITY_REVISIONS_FILE === "string" && env.FACET_CAPABILITY_REVISIONS_FILE.trim()
    ? path.resolve(env.FACET_CAPABILITY_REVISIONS_FILE.trim())
    : null;
  if (fromEnv) return fromEnv;
  const base = typeof root === "string" && root.trim() ? path.resolve(root.trim()) : null;
  if (!base) throw revError("INVALID_REVISION_ROOT", "revisions file needs a root directory or FACET_CAPABILITY_REVISIONS_FILE");
  return path.join(base, "capability-revisions.json");
}

export function emptyRevisionLedger() {
  return { schema: CAPABILITY_REVISIONS_SCHEMA, updatedAt: null, revisions: {} };
}

export function readRevisionLedger(file) {
  const abs = path.resolve(String(file ?? ""));
  if (!fs.existsSync(abs)) return emptyRevisionLedger();
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(abs, "utf8"));
  } catch (err) {
    throw revError("INVALID_REVISION_LEDGER", `revision ledger '${abs}' is not valid JSON: ${err?.message || err}`, { file: abs });
  }
  if (!isPlainObject(doc) || doc.schema !== CAPABILITY_REVISIONS_SCHEMA || !isPlainObject(doc.revisions)) {
    throw revError("INVALID_REVISION_LEDGER", `revision ledger '${abs}' is not a ${CAPABILITY_REVISIONS_SCHEMA} document`, { file: abs });
  }
  return { schema: CAPABILITY_REVISIONS_SCHEMA, updatedAt: doc.updatedAt ?? null, revisions: { ...doc.revisions } };
}

export function writeRevisionLedger(file, ledger) {
  const abs = path.resolve(String(file ?? ""));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const doc = { schema: CAPABILITY_REVISIONS_SCHEMA, updatedAt: ledger.updatedAt ?? null, revisions: ledger.revisions ?? {} };
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  fs.renameSync(tmp, abs);
  return doc;
}

/** Compact summary of one ledger record for CLI/HTTP output. */
export function summarizeRevision(record) {
  if (!isPlainObject(record)) return record;
  return {
    id: record.id,
    target: record.target,
    action: record.action,
    capabilityId: record.capabilityId ?? null,
    title: record.title,
    status: record.status,
    requiresHumanApproval: record.requiresHumanApproval === true,
    requiresIndependentReview: record.requiresIndependentReview === true,
    createdAt: record.createdAt ?? null,
    updatedAt: record.updatedAt ?? null,
    approval: record.approval ?? null,
    independentReview: record.independentReview ?? null,
    rejection: record.rejection ?? null,
    application: record.application ?? null,
  };
}

/** Overlay ledger decisions on one live draft (pure). */
export function mergeProposalWithRevision(proposal, record) {
  const base = { ...proposal, status: record?.status ?? "draft" };
  if (record?.approval) base.approval = record.approval;
  if (record?.independentReview) base.independentReview = record.independentReview;
  if (record?.rejection) base.rejection = record.rejection;
  if (record?.application) base.application = record.application;
  return base;
}

/** Summary block attached to readCapabilityLoop (records, counts, calibrations). */
export function summarizeRevisionLedger(ledger, file = null) {
  const records = Object.values(ledger?.revisions ?? {}).map(summarizeRevision);
  const counts = { approved: 0, rejected: 0, applied: 0 };
  for (const rec of records) {
    if (Object.prototype.hasOwnProperty.call(counts, rec.status)) counts[rec.status] += 1;
  }
  const calibrations = records
    .filter((rec) => rec.status === "applied" && rec.target === "verification-system" && rec.application?.calibration)
    .map((rec) => ({ id: rec.id, ...rec.application.calibration }));
  return {
    file,
    updatedAt: ledger?.updatedAt ?? null,
    counts,
    records,
    calibrations,
  };
}

export function listRevisions({ file, status = null }) {
  const ledger = readRevisionLedger(file);
  const wanted = typeof status === "string" && status.trim() ? status.trim() : null;
  if (wanted && !REVISION_STATUSES.includes(wanted)) {
    throw revError("INVALID_REVISION_STATUS", `unknown revision status '${wanted}' (expected ${REVISION_STATUSES.join("|")})`);
  }
  const revisions = Object.values(ledger.revisions)
    .filter((rec) => !wanted || rec.status === wanted)
    .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")) || String(a.id).localeCompare(String(b.id)))
    .map(summarizeRevision);
  return { schema: CAPABILITY_REVISIONS_SCHEMA, file: path.resolve(file), updatedAt: ledger.updatedAt ?? null, count: revisions.length, revisions };
}

function proposalSnapshot(proposal) {
  return {
    id: proposal.id,
    target: proposal.target,
    action: proposal.action,
    capabilityId: proposal.capabilityId ?? null,
    title: proposal.title,
    reason: proposal.reason ?? null,
    evidence: proposal.evidence ?? {},
    proposedChange: proposal.proposedChange ?? "",
    status: "draft",
    requiresHumanApproval: proposal.requiresHumanApproval === true,
    requiresIndependentReview: proposal.requiresIndependentReview === true,
    ...(proposal.generatedAt ? { generatedAt: proposal.generatedAt } : {}),
  };
}

function validateProposal(proposal) {
  if (!isPlainObject(proposal) || typeof proposal.id !== "string" || !proposal.id.trim()) {
    throw revError("INVALID_PROPOSAL", "proposal with non-empty id is required");
  }
  if (typeof proposal.target !== "string" || typeof proposal.action !== "string") {
    throw revError("INVALID_PROPOSAL", `proposal '${proposal.id}' is missing target/action`);
  }
}

function baseRecord(proposal, existing) {
  const snap = proposalSnapshot(proposal);
  return {
    id: snap.id,
    target: snap.target,
    action: snap.action,
    capabilityId: snap.capabilityId,
    title: snap.title,
    requiresHumanApproval: snap.requiresHumanApproval,
    requiresIndependentReview: snap.requiresIndependentReview,
    proposal: existing?.proposal ?? snap,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    updatedAt: existing?.updatedAt ?? new Date().toISOString(),
    approval: existing?.approval ?? null,
    independentReview: existing?.independentReview ?? null,
    rejection: existing?.rejection ?? null,
    application: existing?.application ?? null,
  };
}

/**
 * draft → approved. verification-system drafts (requiresIndependentReview)
 * require reviewBy provided and different from the approver — the generator /
 * approver can never self-review the verification criteria they are changing.
 */
export function approveCapabilityRevision({
  file,
  proposal,
  by,
  reviewBy = null,
  note = null,
  now = Date.now(),
  method = "human",
} = {}) {
  validateProposal(proposal);
  const actor = cleanActor(by, "by");
  const ledger = readRevisionLedger(file);
  const existing = ledger.revisions[proposal.id];
  if (existing && existing.status !== "draft") {
    throw revError("REVISION_STATE_INVALID", `proposal '${proposal.id}' is already ${existing.status}`, { id: proposal.id, status: existing.status });
  }
  const at = isoTimestamp(now);
  const rec = baseRecord(proposal, existing);
  rec.requiresIndependentReview = proposal.requiresIndependentReview === true;
  if (rec.requiresIndependentReview) {
    const reviewer = typeof reviewBy === "string" ? reviewBy.trim() : "";
    if (!reviewer) {
      throw revError("INDEPENDENT_REVIEW_REQUIRED", `proposal '${proposal.id}' needs an independent reviewer (reviewBy) distinct from the approver`, { id: proposal.id });
    }
    if (reviewer === actor) {
      throw revError("REVIEWER_MUST_DIFFER_FROM_APPROVER", `independent reviewer '${reviewer}' must differ from approver '${actor}'`, { id: proposal.id, by: actor, reviewBy: reviewer });
    }
    rec.independentReview = { by: reviewer, at, ...(typeof note === "string" && note.trim() ? { note: note.trim() } : {}) };
  }
  rec.status = "approved";
  rec.approval = { by: actor, at, method, ...(typeof note === "string" && note.trim() ? { note: note.trim() } : {}) };
  rec.updatedAt = at;
  ledger.revisions[proposal.id] = rec;
  ledger.updatedAt = at;
  writeRevisionLedger(file, ledger);
  return rec;
}

/** draft|approved → rejected (terminal). */
export function rejectCapabilityRevision({
  file,
  proposal,
  by,
  reason = null,
  now = Date.now(),
  method = "human",
} = {}) {
  validateProposal(proposal);
  const actor = cleanActor(by, "by");
  const ledger = readRevisionLedger(file);
  const existing = ledger.revisions[proposal.id];
  if (existing && (existing.status === "applied" || existing.status === "rejected")) {
    throw revError("REVISION_STATE_INVALID", `proposal '${proposal.id}' is already ${existing.status}`, { id: proposal.id, status: existing.status });
  }
  const at = isoTimestamp(now);
  const rec = baseRecord(proposal, existing);
  rec.status = "rejected";
  rec.rejection = { by: actor, at, method, ...(typeof reason === "string" && reason.trim() ? { reason: reason.trim() } : {}) };
  rec.updatedAt = at;
  ledger.revisions[proposal.id] = rec;
  ledger.updatedAt = at;
  writeRevisionLedger(file, ledger);
  return rec;
}

function parsePatch(patch) {
  if (patch == null) return null;
  let obj = patch;
  if (typeof patch === "string") {
    try {
      obj = JSON.parse(patch);
    } catch (err) {
      throw revError("PATCH_INVALID", `patch is not valid JSON: ${err?.message || err}`);
    }
  }
  if (!isPlainObject(obj)) throw revError("PATCH_INVALID", "patch must be a JSON object");
  return obj;
}

function assertPatchKeys(patch, allowed, { target, action }) {
  const unknown = Object.keys(patch).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    throw revError("PATCH_INVALID", `unknown patch keys for ${target}/${action}: ${unknown.join(", ")} (allowed: ${allowed.join(", ")})`, { unknown, allowed });
  }
}

function normalizeStringList(value, field) {
  if (!Array.isArray(value) || value.length === 0) throw revError("PATCH_INVALID", `patch.${field} must be a non-empty array of strings`);
  const out = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) throw revError("PATCH_INVALID", `patch.${field} entries must be non-empty strings`);
    const text = item.trim();
    if (!out.includes(text)) out.push(text);
  }
  return out;
}

function normalizePositiveInt(value, field) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw revError("PATCH_INVALID", `patch.${field} must be a positive integer (got '${value}')`);
  return n;
}

function splitCapabilityId(capabilityId) {
  const raw = typeof capabilityId === "string" ? capabilityId.trim() : "";
  const idx = raw.indexOf(":");
  if (idx <= 0 || idx === raw.length - 1) {
    throw revError("INVALID_CAPABILITY_ID", `capabilityId '${raw}' is not '<pack>:<localId>'`, { capabilityId: capabilityId ?? null });
  }
  return { pack: raw.slice(0, idx), localId: raw.slice(idx + 1) };
}

function atomicWriteText(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function applyManifestRevision({ proposal, patch, packsDir }) {
  if (!packsDir) throw revError("PACKS_DIR_NOT_FOUND", "packsDir is required to apply manifest revisions");
  const { pack, localId } = splitCapabilityId(proposal.capabilityId);
  const manifestPath = path.join(packsDir, pack, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw revError("PACK_NOT_FOUND", `pack '${pack}' manifest not found: ${manifestPath}`, { pack, file: manifestPath });
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err) {
    throw revError("INVALID_PACK_MANIFEST", `pack manifest '${manifestPath}' is not valid JSON: ${err?.message || err}`, { file: manifestPath });
  }
  const list = Array.isArray(manifest?.capabilities) ? manifest.capabilities : [];
  const idx = list.findIndex((c) => isPlainObject(c) && c.id === localId);
  if (idx < 0) {
    throw revError("CAPABILITY_NOT_FOUND", `capability '${localId}' not found in pack '${pack}' manifest`, { capabilityId: proposal.capabilityId, file: manifestPath });
  }
  const p = patch ?? {};
  assertPatchKeys(p, MANIFEST_PATCH_KEYS, { target: proposal.target, action: proposal.action });
  const changes = [];
  const entry = { ...list[idx] };

  const setField = (field, next) => {
    const before = entry[field] === undefined ? null : entry[field];
    const same = JSON.stringify(before) === JSON.stringify(next);
    if (same) return;
    entry[field] = next;
    changes.push({ target: "capability-manifest", file: manifestPath, capabilityId: proposal.capabilityId, field, before, after: next });
  };

  if (proposal.action === "recalibrate-cost") {
    let nextCost;
    if (p.cost !== undefined) nextCost = normalizePositiveInt(p.cost, "cost");
    else {
      const suggested = Number(proposal.evidence?.suggestedCost);
      if (!Number.isFinite(suggested) || suggested <= 0) {
        throw revError("PATCH_REQUIRED", `proposal '${proposal.id}' has no usable evidence.suggestedCost; pass patch.cost`, { id: proposal.id });
      }
      nextCost = Math.max(1, Math.round(suggested));
    }
    setField("cost", nextCost);
  } else if (proposal.action === "revise-capability" || proposal.action === "rewrite-triggers") {
    if (Object.keys(p).length === 0) {
      throw revError("PATCH_REQUIRED", `${proposal.target}/${proposal.action} needs a structured patch (one of: ${MANIFEST_PATCH_KEYS.join(", ")})`, { id: proposal.id, allowed: MANIFEST_PATCH_KEYS });
    }
    if (p.triggers !== undefined) setField("triggers", normalizeStringList(p.triggers, "triggers"));
    if (p.requires !== undefined) setField("requires", normalizeStringList(p.requires, "requires"));
    if (p.cost !== undefined) setField("cost", normalizePositiveInt(p.cost, "cost"));
    if (p.summary !== undefined) {
      if (typeof p.summary !== "string" || !p.summary.trim()) throw revError("PATCH_INVALID", "patch.summary must be a non-empty string");
      setField("summary", p.summary.trim());
    }
  } else {
    throw revError("UNSUPPORTED_REVISION_ACTION", `no manifest application for ${proposal.target}/${proposal.action}`, { id: proposal.id });
  }

  if (changes.length > 0) {
    list[idx] = entry;
    manifest.capabilities = list;
    const errors = validateCapabilityDeclarations(list, { manifest });
    if (errors.length > 0) {
      throw revError("PATCH_INVALID", `manifest capabilities invalid after patch: ${errors.map((e) => e.error).join("; ")}`, { errors });
    }
    atomicWriteText(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return { changes, manifestPath, pack, capabilityId: proposal.capabilityId };
}

function candidateProfileFiles(profilesDir) {
  const abs = path.resolve(String(profilesDir ?? ""));
  let names = [];
  try {
    names = fs.readdirSync(abs, { withFileTypes: true }).filter((d) => d.isFile() && /\.(ya?ml|json)$/i.test(d.name)).map((d) => d.name).sort();
  } catch (err) {
    throw revError("PROFILE_NOT_FOUND", `cannot read capability profiles directory '${abs}': ${err?.code ?? err?.message ?? err}`, { dir: abs });
  }
  return { dir: abs, names: names.map((name) => path.join(abs, name)) };
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

function resolveProfilesDirForApply({ profilesDir = null, env = process.env }) {
  if (typeof profilesDir === "string" && profilesDir.trim()) return path.resolve(profilesDir.trim());
  const fromEnv = typeof env?.FACET_PROFILES_DIR === "string" && env.FACET_PROFILES_DIR.trim() ? path.resolve(env.FACET_PROFILES_DIR.trim()) : null;
  if (fromEnv) return fromEnv;
  const repoDefault = path.join(REPO_ROOT, "capability-profiles");
  if (fs.existsSync(repoDefault)) return repoDefault;
  throw revError("PROFILES_DIR_NOT_FOUND", "capability-profiles directory not found (pass profilesDir / FACET_PROFILES_DIR)");
}

function applyTeamProfileRevision({ proposal, patch, profilesDir, env }) {
  const missing = Array.isArray(proposal.evidence?.missingPermissions)
    ? proposal.evidence.missingPermissions.map((s) => String(s).trim()).filter(Boolean)
    : [];
  if (missing.length === 0) {
    throw revError("PATCH_REQUIRED", `proposal '${proposal.id}' has no evidence.missingPermissions to request`, { id: proposal.id });
  }
  const p = patch ?? {};
  assertPatchKeys(p, PROFILE_PATCH_KEYS, { target: proposal.target, action: proposal.action });
  const capabilityId = proposal.capabilityId;
  let target = null;

  if (p.profileFile !== undefined || p.role !== undefined) {
    const wantFile = typeof p.profileFile === "string" ? p.profileFile.trim() : "";
    const wantRole = typeof p.role === "string" ? p.role.trim() : "";
    if (!wantFile || !wantRole) throw revError("PATCH_INVALID", "team-profile patch needs both profileFile and role");
    const direct = path.resolve(wantFile);
    let file = fs.existsSync(direct) ? direct : null;
    if (!file) {
      if (path.isAbsolute(wantFile)) throw revError("PROFILE_NOT_FOUND", `capability profile '${wantFile}' not found`, { file: direct });
      file = path.join(resolveProfilesDirForApply({ profilesDir, env }), wantFile);
    }
    const { profile } = loadCapabilityProfileFile(file);
    const idx = profile.roles.findIndex((r) => r.id === wantRole);
    if (idx < 0) throw revError("PROFILE_TARGET_NOT_FOUND", `role '${wantRole}' not found in profile '${file}'`, { file, role: wantRole });
    target = { file, profileId: profile.id, roleId: wantRole, roleIndex: idx, role: profile.roles[idx] };
  } else {
    const dir = resolveProfilesDirForApply({ profilesDir, env });
    const { names } = candidateProfileFiles(dir);
    const matches = [];
    for (const file of names) {
      let loaded;
      try {
        loaded = loadCapabilityProfileFile(file);
      } catch {
        continue;
      }
      loaded.profile.roles.forEach((role, roleIndex) => {
        const refs = [...(role.required ?? []), ...(role.optional ?? [])];
        if (refs.includes(capabilityId)) {
          matches.push({ file, profileId: loaded.profile.id, roleId: role.id, roleIndex, role });
        }
      });
    }
    if (matches.length === 0) {
      throw revError("PROFILE_TARGET_NOT_FOUND", `no capability-profile role references '${capabilityId}' under ${dir}`, { capabilityId, dir });
    }
    if (matches.length > 1) {
      throw revError("PROFILE_TARGET_AMBIGUOUS", `capability '${capabilityId}' is referenced by ${matches.length} profile roles; pass patch.profileFile + patch.role`, {
        capabilityId,
        candidates: matches.map((m) => ({ file: m.file, profileId: m.profileId, roleId: m.roleId })),
      });
    }
    target = matches[0];
  }

  const before = Array.isArray(target.role.permissions) ? [...target.role.permissions] : [];
  const after = [...before];
  for (const perm of missing) if (!after.includes(perm)) after.push(perm);
  const added = after.filter((perm) => !before.includes(perm));
  const changes = [];
  if (added.length > 0) {
    const ext = path.extname(target.file).toLowerCase();
    let nextText;
    if (ext === ".json") {
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(target.file, "utf8"));
      } catch (err) {
        throw revError("INVALID_PROFILE", `profile '${target.file}' is not valid JSON: ${err?.message || err}`, { file: target.file });
      }
      const roleDoc = doc.roles?.[target.roleIndex];
      if (!isPlainObject(roleDoc)) throw revError("PROFILE_TARGET_NOT_FOUND", `role index ${target.roleIndex} missing in '${target.file}'`, { file: target.file });
      roleDoc.permissions = after;
      nextText = `${JSON.stringify(doc, null, 2)}\n`;
    } else {
      const text = fs.readFileSync(target.file, "utf8");
      const doc = parseDocument(text);
      if (doc.errors && doc.errors.length > 0) {
        throw revError("INVALID_PROFILE", `profile '${target.file}' is not valid YAML: ${doc.errors[0].message}`, { file: target.file });
      }
      doc.setIn(["roles", target.roleIndex, "permissions"], after);
      nextText = String(doc);
      if (!nextText.endsWith("\n")) nextText += "\n";
    }
    const checked = parseCapabilityProfileText(nextText, { file: target.file });
    const checkedRole = checked.roles.find((r) => r.id === target.roleId);
    if (!checkedRole || !added.every((perm) => (checkedRole.permissions ?? []).includes(perm))) {
      throw revError("PROFILE_APPLY_FAILED", `profile '${target.file}' did not validate after adding permissions`, { file: target.file });
    }
    atomicWriteText(target.file, nextText);
    changes.push({
      target: "team-profile",
      file: target.file,
      profileId: target.profileId,
      role: target.roleId,
      field: "permissions",
      before,
      after,
      added,
    });
  }
  return { changes, file: target.file, profileId: target.profileId, role: target.roleId };
}

function applyVerificationSystemRevision({ proposal, patch, record, actor, at }) {
  if (record?.requiresIndependentReview === true && !record?.independentReview?.by) {
    throw revError("INDEPENDENT_REVIEW_REQUIRED", `proposal '${proposal.id}' needs a recorded independent review before applying`, { id: proposal.id });
  }
  const p = patch ?? {};
  assertPatchKeys(p, ["acceptanceGuide"], { target: proposal.target, action: proposal.action });
  const guide = typeof p.acceptanceGuide === "string" ? p.acceptanceGuide.trim() : "";
  if (!guide) {
    throw revError("PATCH_REQUIRED", "verification-system revisions need a human-authored patch.acceptanceGuide (machine-checkable / judge policy)", { id: proposal.id });
  }
  return {
    changes: [],
    calibration: { acceptanceGuide: guide, appliedBy: actor, appliedAt: at },
  };
}

function collectAppliedEntries({ proposal, applied, packsDir, profilesDir, env }) {
  const entries = [];
  const seen = new Set();
  const add = (kind, base, file) => {
    if (!base || !file) return;
    const absBase = path.resolve(base);
    const absFile = path.resolve(file);
    const rel = path.relative(absBase, absFile);
    if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return;
    const relPath = rel.split(path.sep).join("/");
    const key = `${kind}/${relPath}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ kind, relPath, filePath: absFile });
  };
  const changes = Array.isArray(applied.changes) ? applied.changes : [];
  if (proposal.target === "capability-manifest" || proposal.target === "resource") {
    for (const change of changes) add("packs", packsDir, change.file);
  } else if (proposal.target === "team-profile") {
    let base = null;
    try {
      base = typeof profilesDir === "string" && profilesDir.trim()
        ? path.resolve(profilesDir)
        : resolveProfilesDirForApply({ profilesDir, env });
    } catch {
      base = null;
    }
    for (const change of changes) add("profiles", base, change.file ?? applied.file);
    if (changes.length === 0 && applied.file) add("profiles", base, applied.file);
  }
  return entries;
}

/**
 * approved → applied. Applies the approved revision to its target:
 *   · capability-manifest / resource → packs/<pack>/manifest.json capabilities[]
 *   · team-profile → capability-profiles/*.yaml role.permissions (comments kept)
 *   · verification-system → human-authored acceptanceGuide recorded in ledger
 * Patch-required actions (revise-capability / rewrite-triggers /
 * calibrate-acceptance) throw PATCH_REQUIRED without a structured patch.
 *
 * Every changed runtime file is also snapshotted into the durable applied
 * store (capability-applied/) so a later runtime-tree sync cannot silently lose
 * the applied revision; the loop tick reconciles those snapshots back.
 */
export function applyCapabilityRevision({
  file,
  proposal,
  by,
  patch = null,
  now = Date.now(),
  method = "human",
  packsDir = null,
  profilesDir = null,
  appliedStoreDir = null,
  env = process.env,
} = {}) {
  validateProposal(proposal);
  const actor = cleanActor(by, "by");
  const ledger = readRevisionLedger(file);
  const existing = ledger.revisions[proposal.id];
  if (!existing) {
    throw revError("REVISION_NOT_APPROVED", `proposal '${proposal.id}' has not been approved yet`, { id: proposal.id });
  }
  if (existing.status === "applied") {
    throw revError("REVISION_STATE_INVALID", `proposal '${proposal.id}' is already applied`, { id: proposal.id, status: "applied" });
  }
  if (existing.status !== "approved") {
    throw revError("REVISION_NOT_APPROVED", `proposal '${proposal.id}' is ${existing.status}; approve it before applying`, { id: proposal.id, status: existing.status });
  }
  const at = isoTimestamp(now);
  const normalized = parsePatch(patch);
  const rec = {
    ...existing,
    application: { by: actor, at, method },
  };
  let applied;
  if (proposal.target === "capability-manifest" || proposal.target === "resource") {
    applied = applyManifestRevision({ proposal, patch: normalized, packsDir });
  } else if (proposal.target === "team-profile") {
    applied = applyTeamProfileRevision({ proposal, patch: normalized, profilesDir, env });
  } else if (proposal.target === "verification-system") {
    applied = applyVerificationSystemRevision({ proposal, patch: normalized, record: existing, actor, at });
  } else {
    throw revError("UNSUPPORTED_REVISION_TARGET", `unsupported revision target '${proposal.target}'`, { id: proposal.id, target: proposal.target });
  }

  const entries = collectAppliedEntries({ proposal, applied, packsDir, profilesDir, env });
  let durable = null;
  let durableError = null;
  if (entries.length > 0) {
    try {
      const storeDir = resolveAppliedStoreDir({
        root: path.dirname(path.resolve(String(file ?? ""))),
        env,
        storeDir: appliedStoreDir,
      });
      durable = recordAppliedFiles({
        storeDir,
        entries,
        revisionId: proposal.id,
        by: actor,
        now,
        env,
      });
    } catch (err) {
      durableError = { code: err?.code ?? "CAPABILITY_APPLIED_STORE_ERROR", message: err?.message || String(err) };
    }
  }

  rec.status = "applied";
  rec.updatedAt = at;
  rec.application = {
    by: actor,
    at,
    method,
    changed: (applied.changes?.length ?? 0) > 0,
    changes: applied.changes ?? [],
    ...(applied.calibration
      ? { calibration: { ...applied.calibration, appliedBy: actor, appliedAt: at } }
      : {}),
    ...(durable
      ? {
          durable: {
            schema: durable.schema,
            storeDir: durable.storeDir,
            recorded: durable.recorded,
            ...(durable.sourceMirror.length ? { sourceMirror: durable.sourceMirror } : {}),
          },
        }
      : {}),
    ...(durableError ? { durableError } : {}),
  };
  ledger.revisions[proposal.id] = rec;
  ledger.updatedAt = at;
  writeRevisionLedger(file, ledger);
  return rec;
}

/**
 * Opt-in auto-apply policy: approve + apply drafts whose action is in the
 * explicit `allow` list and whose target is not verification-system. Only
 * structured actions are accepted in the allowlist (AUTO_APPLY_ACTIONS).
 * Returns {ok, dryRun, by, allow, considered, applied, planned, skipped, failures}.
 */
export function autoApplyRevisions({
  file,
  loop,
  by,
  allow = [],
  dryRun = false,
  packsDir = null,
  profilesDir = null,
  appliedStoreDir = null,
  env = process.env,
  now = Date.now(),
} = {}) {
  const actor = cleanActor(by, "by");
  const rawAllow = Array.isArray(allow) ? allow : typeof allow === "string" ? allow.split(",") : [];
  const allowList = [...new Set(rawAllow.map((s) => String(s).trim()).filter(Boolean))];
  const bad = allowList.filter((action) => !AUTO_APPLY_ACTIONS.includes(action));
  if (bad.length > 0 || allowList.length === 0) {
    throw revError(
      "INVALID_AUTO_APPLY_ALLOWLIST",
      `auto-apply allowlist must be a non-empty subset of [${AUTO_APPLY_ACTIONS.join(", ")}]${bad.length ? ` (got: ${bad.join(", ")})` : ""}`,
      { allow: allowList, allowed: AUTO_APPLY_ACTIONS },
    );
  }
  const proposals = Array.isArray(loop?.proposals?.proposals) ? loop.proposals.proposals : [];
  const ledger = readRevisionLedger(file);
  const planned = [];
  const applied = [];
  const skipped = [];
  const failures = [];
  for (const proposal of proposals) {
    const status = ledger.revisions[proposal.id]?.status ?? proposal.status ?? "draft";
    if (status === "rejected" || status === "applied") {
      skipped.push({ id: proposal.id, target: proposal.target, action: proposal.action, reason: status });
      continue;
    }
    if (proposal.target === "verification-system" || proposal.requiresIndependentReview === true) {
      skipped.push({ id: proposal.id, target: proposal.target, action: proposal.action, reason: "requires-independent-review" });
      continue;
    }
    if (!allowList.includes(proposal.action)) {
      skipped.push({ id: proposal.id, target: proposal.target, action: proposal.action, reason: "not-allowlisted" });
      continue;
    }
    if (dryRun) {
      planned.push({ id: proposal.id, target: proposal.target, action: proposal.action, capabilityId: proposal.capabilityId ?? null, status });
      continue;
    }
    try {
      if (status === "draft") {
        approveCapabilityRevision({ file, proposal, by: actor, now, method: "auto-policy", note: "auto-apply policy" });
      }
      const rec = applyCapabilityRevision({
        file,
        proposal: ledger.revisions[proposal.id]?.proposal ?? proposal,
        by: actor,
        now,
        method: "auto-policy",
        packsDir,
        profilesDir,
        appliedStoreDir,
        env,
      });
      applied.push(summarizeRevision(rec));
    } catch (err) {
      failures.push({ id: proposal.id, target: proposal.target, action: proposal.action, code: err?.code ?? "CAPABILITY_REVISION_ERROR", message: err?.message || String(err) });
    }
  }
  return {
    ok: failures.length === 0,
    dryRun: dryRun === true,
    by: actor,
    allow: allowList,
    considered: planned.length + applied.length + failures.length,
    applied,
    planned,
    skipped,
    failures,
  };
}