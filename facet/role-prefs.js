// ── Role preference write face — validation + persistence (user 2026-12-13) ──
//
// 「tide 的系统配置其实就是 pack（agent teams）的配置，也应该能让人看到和管理」。
// This module is the write half of the role-preference plane: the board reads
// the CURRENT config through `/api/tide/role-prefs` (GET) and changes ONE role
// at a time through PUT. The file is the same ~/.facet/harness.json the
// dispatcher reads each card (`rolePreferenceFor`), so a change takes effect on
// the next card without a restart.
//
// Validation is deliberately the SAME judgment the dispatcher applies — a
// cross-family model (fable on doubao) is refused HERE, not discovered as a
// 1-second session death later:
//   · harness must be a catalog ACP harness (harness-models KNOWN_HARNESSES);
//   · model, when given, must be in that harness's known list;
//   · a harness whose entrypoint is not installed is SAVED but reported
//     `available:false` — the operator is allowed to pre-configure a harness
//     they are about to install, but the board must not pretend it will run.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { KNOWN_HARNESSES, KNOWN_HARNESS_MODELS, smartModelOf, harnessKnowsModel } from "../scripts/lib/harness-models.mjs";
import { PREF_ROLES } from "../scripts/lib/role-preference.mjs";

// The friendly spellings configs and operators already use → catalog ids.
const KNOWN_ALIASES = Object.freeze({ claude: "claude-code", acp: "claude-code" });

/** Same file the CLI's harness-config reads; FACET_HARNESS_CONFIG wins there too. */
export function rolePrefsFilePath({ env = process.env } = {}) {
  if (env.FACET_HARNESS_CONFIG) return env.FACET_HARNESS_CONFIG;
  const root = env.FACET_HOME || homedir();
  return path.join(root, ".facet", "harness.json");
}

function readDoc(file) {
  try {
    const doc = JSON.parse(readFileSync(file, "utf8"));
    return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
  } catch {
    return {};
  }
}

/**
 * The read face: one row per role with the CURRENT preference and its runtime
 * facts. `roles` is the closed set the board renders; an unknown extra key in
 * the file is surfaced too (never silently dropped — a stale hand-edit should
 * be visible).
 */
export function readRolePrefs({ file = null, available = [], env = process.env } = {}) {
  const f = file || rolePrefsFilePath({ env });
  const doc = readDoc(f);
  const prefs = doc.rolePrefs && typeof doc.rolePrefs === "object" ? doc.rolePrefs : {};
  const avail = new Set(Array.isArray(available) ? available : []);
  const rows = [];
  const seen = new Set();
  for (const role of [...PREF_ROLES, ...Object.keys(prefs)]) {
    if (seen.has(role)) continue;
    seen.add(role);
    const pref = prefs[role] ?? null;
    const rawHarness = typeof pref?.harness === "string" && pref.harness.trim() ? pref.harness.trim() : null;
    // The dropdown's option values are catalog ids; a config written with the
    // friendly spelling ("claude") would match no option and render as unset.
    const harness = rawHarness === null ? null : (KNOWN_ALIASES[rawHarness] ?? rawHarness);
    const model = typeof pref?.model === "string" && pref.model.trim() ? pref.model.trim() : null;
    rows.push({
      role,
      harness,
      model,
      knownRole: PREF_ROLES.includes(role),
      // undefined availability (no probe passed) must not read as "unavailable".
      available: harness ? (avail.has(harness) ? true : avail.size ? false : null) : null,
      harnessExists: harness ? KNOWN_HARNESSES.includes(harness) : null,
      // Every selectable harness for the board's dropdown, with its model list.
      harnesses: KNOWN_HARNESSES.map((h) => ({ id: h, models: KNOWN_HARNESS_MODELS[h]?.priority ?? [], smart: smartModelOf(h) })),
    });
  }
  return { ok: true, file: f, roles: rows };
}

/**
 * Validate ONE role update. Returns { ok, error? , pref? }. Pure of disk.
 * `null` harness clears the preference (back to the default chain).
 * Friendly names the config already speaks (`claude`) canonicalize to their
 * catalog id (`claude-code`) — the validation set and the dispatched argv must
 * agree on ONE spelling.
 */
export function validateRolePrefUpdate({ role, harness = null, model = null } = {}) {
  const r = typeof role === "string" ? role.trim() : "";
  if (!r) return { ok: false, code: "role_required", error: "role 必填" };
  if (!PREF_ROLES.includes(r)) {
    return { ok: false, code: "role_unknown", error: `role '${r}' 不在 ${PREF_ROLES.join("|")}` };
  }
  const raw = harness == null || harness === "" ? null : String(harness).trim();
  const h = raw === null ? null : (KNOWN_ALIASES[raw] ?? raw);
  if (h !== null && !KNOWN_HARNESSES.includes(h)) {
    return { ok: false, code: "harness_unknown", error: `harness '${raw}' 不在 catalog 的 ACP 集合（${KNOWN_HARNESSES.join("|")}）` };
  }
  const m = model == null || model === "" ? null : String(model).trim();
  if (h === null && m !== null) {
    return { ok: false, code: "model_needs_harness", error: "只给 model 不给 harness 无意义——先选 harness，或两项都清空" };
  }
  if (h !== null && m !== null && !harnessKnowsModel(h, m)) {
    return {
      ok: false,
      code: "model_mismatch",
      error: `model '${m}' 不属于 ${h}（可选：${KNOWN_HARNESS_MODELS[h]?.priority.join("|") ?? "未知"}）——跨家族模型会 1 秒死`,
    };
  }
  return { ok: true, pref: h === null ? null : { harness: h, model: m ?? smartModelOf(h) } };
}

/**
 * Apply ONE validated update to the file. Read-modify-write on the WHOLE doc so
 * the other planes (models/limits/priority/agents…) the operator set are
 * preserved byte-for-byte. Returns the write face's answer.
 */
export function applyRolePrefUpdate({ role, harness = null, model = null, file = null, available = [], env = process.env } = {}) {
  const v = validateRolePrefUpdate({ role, harness, model });
  if (!v.ok) return v;
  const f = file || rolePrefsFilePath({ env });
  const doc = readDoc(f);
  const prefs = doc.rolePrefs && typeof doc.rolePrefs === "object" && !Array.isArray(doc.rolePrefs) ? { ...doc.rolePrefs } : {};
  if (v.pref === null) delete prefs[role];
  else prefs[role] = v.pref;
  doc.rolePrefs = prefs;
  if (!doc.schema) doc.schema = "facet-harness-config/v1";
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(doc, null, 2) + "\n", "utf8");
  try { chmodSync(f, 0o600); } catch { /* best-effort; pre-existing mode */ }
  const avail = new Set(Array.isArray(available) ? available : []);
  return {
    ok: true,
    role,
    pref: v.pref,
    generatedModel: v.pref && model == null ? v.pref.model : null,
    // Saved-but-not-installed is legal; the board shows it as yellow, not green.
    available: !v.pref ? null : avail.size ? avail.has(v.pref.harness) : null,
  };
}
