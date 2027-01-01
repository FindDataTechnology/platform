// ── Ability layer (ability/1, ability-mount/1) ──────────────────────────────
//
// Ability is a first-class, independently versioned delivery object: skills,
// tool declarations, contract and permissions travel together, while packs and
// agents only hold `{ id, range, channel }` references. Pure functions here:
// manifest validation, semver range selection, digest and mount snapshot.
// No IO, no clock: the host passes `now` explicitly.

import { createHash } from "node:crypto";

export const ABILITY_SCHEMA = "ability/1";
export const ABILITY_MOUNT_SCHEMA = "ability-mount/1";

// ── 界面出口声明（bind-ability-to-dashboard · us-ability-interface-decl）─────
// 一个 ability 可以声明自己出现在哪些界面（surfaces）、由哪些 widget 取数
// （widgets: op/type/gate）、可触发哪些动作（actions）。声明是可选的：
// 不声明 = 没有界面出口，旧 manifest 行为不变。
// op 必须先在 `ops` 里声明——「声明的 op 不在该 ability 的 ops 里」是
// fail-closed 的发布门禁：没有 ops 清单就不允许挂 widget。
export const ABILITY_SURFACES = Object.freeze(["workbench", "dashboard", "entry", "object"]);
export const ABILITY_WIDGET_TYPES = Object.freeze([
  "metric",
  "chart",
  "table",
  "text",
  "list",
  "timeline",
  "form",
  "action",
]);
export const ABILITY_GATES = Object.freeze([
  "dashboard.read",
  "dashboard.run",
  "dashboard.update_self",
  "dashboard.publish",
  "dashboard.evaluate",
]);

/** 把 manifest / 目录条目里的界面声明投影成统一形状；未声明返回 null。 */
export function abilityInterfaceOf(source) {
  if (!isObj(source)) return null;
  const pick = (key) => (Array.isArray(source[key]) ? source[key] : undefined);
  const out = {};
  if (pick("surfaces")) out.surfaces = [...source.surfaces];
  if (Array.isArray(source.widgets)) out.widgets = source.widgets.map((w) => (isObj(w) ? { ...w } : w));
  if (pick("actions")) out.actions = [...source.actions];
  if (pick("ops")) out.ops = [...source.ops];
  return Object.keys(out).length > 0 ? out : null;
}

/** 界面声明的四个错误码之外，这里是唯一的校验实现（发布门禁与目录投影共用）。 */
export function validateAbilityInterface(source) {
  const errors = [];
  const fail = (error, entry, code) => errors.push({ error, ...(entry ? { entry } : {}), ...(code ? { code } : {}) });
  if (!isObj(source)) return { ok: true, errors };
  const declared = source.surfaces !== undefined || source.widgets !== undefined || source.actions !== undefined;
  if (!declared) return { ok: true, errors };

  const ops = new Set();
  if (source.ops !== undefined) {
    if (!Array.isArray(source.ops)) {
      fail("ops must be an array of operation names", "ops", "ABILITY_OP_UNRESOLVED");
    } else {
      source.ops.forEach((op, i) => {
        if (!str(op)) fail("ops entries must be non-empty strings", `ops[${i}]`, "ABILITY_OP_UNRESOLVED");
        else ops.add(op);
      });
    }
  }

  if (source.surfaces !== undefined) {
    if (!Array.isArray(source.surfaces)) {
      fail(`surfaces must be an array (one of ${ABILITY_SURFACES.join(", ")})`, "surfaces", "ABILITY_SURFACE_UNKNOWN");
    } else {
      source.surfaces.forEach((surface, i) => {
        if (!ABILITY_SURFACES.includes(surface)) {
          fail(`unknown surface '${String(surface)}' (must be one of ${ABILITY_SURFACES.join(", ")})`, `surfaces[${i}]`, "ABILITY_SURFACE_UNKNOWN");
        }
      });
    }
  }

  if (source.widgets !== undefined) {
    if (!Array.isArray(source.widgets)) {
      fail("widgets must be an array of { op, type, gate? }", "widgets", "ABILITY_WIDGET_TYPE_UNKNOWN");
    } else {
      source.widgets.forEach((widget, i) => {
        const entry = `widgets[${i}]`;
        if (!isObj(widget)) {
          fail("widget must be an object { op, type, gate? }", entry, "ABILITY_WIDGET_TYPE_UNKNOWN");
          return;
        }
        if (!ABILITY_WIDGET_TYPES.includes(widget.type)) {
          fail(`unknown widget type '${String(widget.type)}' (must be one of ${ABILITY_WIDGET_TYPES.join(", ")})`, `${entry}.type`, "ABILITY_WIDGET_TYPE_UNKNOWN");
        }
        if (widget.gate !== undefined && !ABILITY_GATES.includes(widget.gate)) {
          fail(`unknown gate '${String(widget.gate)}' (must be one of ${ABILITY_GATES.join(", ")})`, `${entry}.gate`, "ABILITY_GATE_UNKNOWN");
        }
        const op = str(widget.op);
        if (!op) fail("widget.op is required (the operation this widget reads)", `${entry}.op`, "ABILITY_OP_UNRESOLVED");
        else if (!ops.has(op)) fail(`op '${op}' is not declared in ops[] of this ability`, `${entry}.op`, "ABILITY_OP_UNRESOLVED");
      });
    }
  }

  if (source.actions !== undefined) {
    if (!Array.isArray(source.actions)) {
      fail("actions must be an array of operation names declared in ops[]", "actions", "ABILITY_OP_UNRESOLVED");
    } else {
      source.actions.forEach((action, i) => {
        const op = str(action);
        if (!op) fail("actions entries must be non-empty strings", `actions[${i}]`, "ABILITY_OP_UNRESOLVED");
        else if (!ops.has(op)) fail(`action '${op}' is not declared in ops[] of this ability`, `actions[${i}]`, "ABILITY_OP_UNRESOLVED");
      });
    }
  }

  return { ok: errors.length === 0, errors };
}
export const ABILITY_PREVIEW_KINDS = Object.freeze(["chat", "meeting", "generic"]);

/**
 * `presentation` is an optional display hint on the same manifest. It is
 * validated fail-closed so the human projection never invents malformed copy,
 * but it carries no runtime execution semantics: AI/consumers keep reading
 * contract/toolkit/components/dashboards/host_mount unchanged.
 */
export function validateAbilityPresentation(source) {
  const errors = [];
  const fail = (error, entry, code) => errors.push({ error, ...(entry ? { entry } : {}), ...(code ? { code } : {}) });
  if (source === undefined) return { ok: true, errors };
  if (!isObj(source)) {
    fail("presentation must be an object", "presentation", "ABILITY_PRESENTATION_INVALID");
    return { ok: false, errors };
  }
  const checkBlock = (block, entry, allowPreview) => {
    if (!isObj(block)) {
      fail("presentation block must be an object", entry, "ABILITY_PRESENTATION_INVALID");
      return;
    }
    if (block.title !== undefined) {
      if (typeof block.title !== "string" || !block.title.trim()) {
        fail("presentation.title must be a non-empty string", `${entry}.title`, "ABILITY_PRESENTATION_INVALID");
      } else if (block.title.length > 160) {
        fail("presentation.title is too long (max 160 chars)", `${entry}.title`, "ABILITY_PRESENTATION_INVALID");
      }
    }
    if (block.tagline !== undefined) {
      if (typeof block.tagline !== "string" || !block.tagline.trim()) {
        fail("presentation.tagline must be a non-empty string", `${entry}.tagline`, "ABILITY_PRESENTATION_INVALID");
      } else if (block.tagline.length > 240) {
        fail("presentation.tagline is too long (max 240 chars)", `${entry}.tagline`, "ABILITY_PRESENTATION_INVALID");
      }
    }
    for (const field of ["audience", "highlights"]) {
      if (block[field] === undefined) continue;
      if (!Array.isArray(block[field]) || block[field].some((item) => typeof item !== "string" || !item.trim())) {
        fail(`presentation.${field} must be an array of non-empty strings`, `${entry}.${field}`, "ABILITY_PRESENTATION_INVALID");
      } else if (block[field].length > (field === "audience" ? 6 : 8)) {
        fail(`presentation.${field} carries too many entries`, `${entry}.${field}`, "ABILITY_PRESENTATION_INVALID");
      }
    }
    if (block.scenarios !== undefined) {
      if (!Array.isArray(block.scenarios)) {
        fail("presentation.scenarios must be an array", `${entry}.scenarios`, "ABILITY_PRESENTATION_INVALID");
      } else {
        if (block.scenarios.length > 5) {
          fail("presentation.scenarios carries too many entries (max 5)", `${entry}.scenarios`, "ABILITY_PRESENTATION_INVALID");
        }
        block.scenarios.forEach((scenario, i) => {
          const path = `${entry}.scenarios[${i}]`;
          if (!isObj(scenario)) {
            fail("presentation scenario must be an object", path, "ABILITY_PRESENTATION_INVALID");
            return;
          }
          if (typeof scenario.title !== "string" || !scenario.title.trim() || scenario.title.length > 120) {
            fail("presentation scenario title is required (max 120 chars)", `${path}.title`, "ABILITY_PRESENTATION_INVALID");
          }
          if (scenario.description !== undefined && (typeof scenario.description !== "string" || scenario.description.length > 400)) {
            fail("presentation scenario description must be a string (max 400 chars)", `${path}.description`, "ABILITY_PRESENTATION_INVALID");
          }
          if (scenario.prompt !== undefined && (typeof scenario.prompt !== "string" || !scenario.prompt.trim() || scenario.prompt.length > 600)) {
            fail("presentation scenario prompt must be a non-empty string (max 600 chars)", `${path}.prompt`, "ABILITY_PRESENTATION_INVALID");
          }
        });
      }
    }
    if (allowPreview && block.preview !== undefined && !ABILITY_PREVIEW_KINDS.includes(block.preview)) {
      fail(
        `presentation.preview must be one of ${ABILITY_PREVIEW_KINDS.join(", ")}`,
        `${entry}.preview`,
        "ABILITY_PRESENTATION_INVALID",
      );
    }
  };
  checkBlock(source, "presentation", true);
  if (source.i18n !== undefined) {
    if (!isObj(source.i18n)) {
      fail("presentation.i18n must be an object", "presentation.i18n", "ABILITY_PRESENTATION_INVALID");
    } else {
      for (const [locale, block] of Object.entries(source.i18n)) {
        const entry = `presentation.i18n.${locale}`;
        if (!/^[a-z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(locale)) {
          fail(`presentation locale '${locale}' must be a lower-case BCP-47 tag`, entry, "ABILITY_PRESENTATION_INVALID");
          continue;
        }
        checkBlock(block, entry, false);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function str(v) {
  return typeof v === "string" ? v.trim() : "";
}

/** Deterministic JSON (sorted object keys) used for content digests. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (isObj(value)) {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function sha256Hex(text) {
  return createHash("sha256").update(String(text)).digest("hex");
}

export function abilityDigest(manifest) {
  return sha256Hex(canonicalJson(manifest));
}

export function parseSemver(version) {
  const m = SEMVER_RE.exec(str(version));
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split(".") : [],
  };
}

export function isValidSemver(version) {
  return Boolean(parseSemver(version));
}

function comparePrerelease(a, b) {
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1; // release > prerelease
  if (!b.length) return -1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    if (a[i] === b[i]) continue;
    const an = /^\d+$/.test(a[i]);
    const bn = /^\d+$/.test(b[i]);
    if (an && bn) return Number(a[i]) - Number(b[i]);
    return String(a[i]).localeCompare(String(b[i]));
  }
  return 0;
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) throw new Error(`invalid semver: ${!pa ? a : b}`);
  for (const k of ["major", "minor", "patch"]) {
    if (pa[k] !== pb[k]) return pa[k] - pb[k];
  }
  return comparePrerelease(pa.prerelease, pb.prerelease);
}

function upperBoundForCaret(p) {
  if (p.major > 0) return `${p.major + 1}.0.0`;
  if (p.minor > 0) return `0.${p.minor + 1}.0`;
  return `0.0.${p.patch + 1}`;
}

function upperBoundForTilde(p) {
  return `${p.major}.${p.minor + 1}.0`;
}

function satisfiesComparator(version, comparator, allowPrerelease) {
  const raw = str(comparator);
  const v = parseSemver(version);
  if (!v) return false;
  if (v.prerelease.length && !allowPrerelease && !raw.includes("-")) return false;
  if (!raw || raw === "*" || raw === "latest") return true;

  // Wildcards: 1.x / 1.2.x
  const wildcard = /^v?(\d+)(?:\.(\d+))?\.(?:x|\*)$/.exec(raw);
  if (wildcard) {
    if (Number(wildcard[1]) !== v.major) return false;
    if (wildcard[2] !== undefined && Number(wildcard[2]) !== v.minor) return false;
    return true;
  }

  if (raw.startsWith("^")) {
    const base = parseSemver(raw.slice(1));
    if (!base) return false;
    const allowPre = allowPrerelease || base.prerelease.length > 0;
    if (v.prerelease.length && !allowPre) return false;
    return compareSemver(version, raw.slice(1)) >= 0 && compareSemver(version, upperBoundForCaret(base)) < 0;
  }
  if (raw.startsWith("~")) {
    const base = parseSemver(raw.slice(1));
    if (!base) return false;
    const allowPre = allowPrerelease || base.prerelease.length > 0;
    if (v.prerelease.length && !allowPre) return false;
    return compareSemver(version, raw.slice(1)) >= 0 && compareSemver(version, upperBoundForTilde(base)) < 0;
  }
  for (const [op, fn] of [
    [">=", (c) => c >= 0],
    ["<=", (c) => c <= 0],
    [">", (c) => c > 0],
    ["<", (c) => c < 0],
    ["=", (c) => c === 0],
  ]) {
    if (raw.startsWith(op)) {
      const target = str(raw.slice(op.length));
      if (!isValidSemver(target)) return false;
      return fn(compareSemver(version, target));
    }
  }
  if (!isValidSemver(raw)) return false;
  return compareSemver(version, raw) === 0;
}

/**
 * True when `version` satisfies a semver range. Supports `*`, `1.x`, `^`, `~`,
 * comparison operators, exact versions and `&&`/space/comma conjunctions.
 */
export function satisfiesRange(version, range) {
  if (!isValidSemver(version)) return false;
  const raw = str(range) || "*";
  const parts = raw
    .split(/\s*(?:,|&&)\s*|\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return true;
  const allowPrerelease = parts.some((p) => p.includes("-"));
  return parts.every((p) => satisfiesComparator(version, p, allowPrerelease));
}

/** Highest semver satisfying the range; prereleases require an explicit range. */
export function selectVersion(versions, range) {
  const raw = str(range) || "*";
  const list = (Array.isArray(versions) ? versions : [])
    .map((v) => String(v))
    .filter((v) => isValidSemver(v) && satisfiesRange(v, raw));
  if (list.length === 0) return null;
  list.sort((a, b) => compareSemver(b, a));
  return list[0];
}

/** Summary of the four composable ability delivery surfaces (contract + kit surfaces). */
export function abilitySurfaceSummary(manifest) {
  const listOf = (key) => (isObj(manifest) && Array.isArray(manifest[key]) ? manifest[key] : []);
  const toolkit = listOf("toolkit");
  const components = listOf("components");
  const dashboards = listOf("dashboards");
  const hasContract = isObj(manifest?.contract) && Object.keys(manifest.contract).length > 0;
  const surfaces = [
    ...(hasContract ? ["contract"] : []),
    ...(toolkit.length > 0 ? ["toolkit"] : []),
    ...(components.length > 0 ? ["components"] : []),
    ...(dashboards.length > 0 ? ["dashboards"] : []),
  ];
  const countNested = (entries, key) => entries.reduce((n, entry) => {
    if (!isObj(entry) || !Array.isArray(entry[key])) return n;
    return n + entry[key].length;
  }, 0);
  return {
    surfaces,
    surfaceCounts: {
      contract: hasContract ? 1 : 0,
      toolkit: toolkit.length,
      components: components.length,
      dashboards: dashboards.length,
      tools: countNested(toolkit, "tools"),
      widgets: countNested(dashboards, "widgets"),
    },
  };
}

export function validateAbilityManifest(manifest) {
  const errors = [];
  const fail = (error, entry, code) => errors.push({ error, ...(entry ? { entry } : {}), ...(code ? { code } : {}) });
  if (!isObj(manifest)) {
    fail("ability manifest must be an object");
    return { ok: false, errors };
  }
  if (manifest.schema !== ABILITY_SCHEMA) {
    fail(`schema must be '${ABILITY_SCHEMA}'`, "schema", "ABILITY_SCHEMA_INVALID");
  }
  const id = str(manifest.id);
  if (!id || !ID_RE.test(id)) fail("id must match ^[a-z0-9][a-z0-9._-]{0,63}$ (lowercase id, up to 64 chars)", "id", "ABILITY_ID_INVALID");
  if (!str(manifest.name)) fail("name is required", "name", "ABILITY_NAME_REQUIRED");
  if (!str(manifest.description)) fail("description is required", "description", "ABILITY_DESCRIPTION_REQUIRED");
  if (!isValidSemver(manifest.version)) fail("version must be valid semver (x.y.z)", "version", "ABILITY_VERSION_INVALID");

  if (manifest.i18n !== undefined) {
    if (!isObj(manifest.i18n)) {
      fail("i18n must be an object mapping locale tags to display-field overrides", "i18n", "ABILITY_I18N_INVALID");
    } else {
      const locales = Object.keys(manifest.i18n);
      if (locales.length === 0) {
        fail("i18n must carry at least one locale block (omit the key instead of an empty object)", "i18n", "ABILITY_I18N_INVALID");
      }
      const seenLocales = new Map();
      for (const locale of locales) {
        const entry = `i18n.${locale}`;
        if (!/^[a-z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(locale)) {
          fail(`i18n locale '${locale}' must be a lower-case BCP-47 tag`, entry, "ABILITY_I18N_INVALID");
          continue;
        }
        const canonical = locale.toLowerCase();
        if (seenLocales.has(canonical)) {
          fail(
            `duplicate locale '${locale}' collides case-insensitively with '${seenLocales.get(canonical)}'`,
            entry,
            "ABILITY_I18N_INVALID",
          );
          continue;
        }
        seenLocales.set(canonical, locale);
        const block = manifest.i18n[locale];
        if (!isObj(block)) {
          fail("i18n locale block must be an object of display-field overrides", entry, "ABILITY_I18N_INVALID");
          continue;
        }
        const keys = Object.keys(block);
        if (keys.length === 0) {
          fail("i18n locale block must override at least one display field", entry, "ABILITY_I18N_INVALID");
        }
        for (const key of keys) {
          const fieldEntry = `${entry}.${key}`;
          if (key !== "name" && key !== "description") {
            fail(`i18n locale block has unknown key '${key}' (only name, description)`, fieldEntry, "ABILITY_I18N_INVALID");
            continue;
          }
          if (typeof block[key] !== "string" || !block[key].trim()) {
            fail("i18n display field must be a non-empty string", fieldEntry, "ABILITY_I18N_INVALID");
          } else if (block[key].length > (key === "description" ? 4000 : 240)) {
            fail(`i18n ${key} is too long`, fieldEntry, "ABILITY_I18N_INVALID");
          }
        }
      }
    }
  }

  if (manifest.contract !== undefined) {
    if (!isObj(manifest.contract)) fail("contract must be an object", "contract");
  }
  if (manifest.compatibility !== undefined) {
    if (!isObj(manifest.compatibility)) {
      fail("compatibility must be an object", "compatibility", "ABILITY_COMPATIBILITY_INVALID");
    } else {
      if (typeof manifest.compatibility.breaking !== "boolean") {
        fail("compatibility.breaking must be a boolean", "compatibility.breaking", "ABILITY_COMPATIBILITY_INVALID");
      }
      if (manifest.compatibility.notes !== undefined && typeof manifest.compatibility.notes !== "string") {
        fail("compatibility.notes must be a string", "compatibility.notes", "ABILITY_COMPATIBILITY_INVALID");
      }
    }
  }
  if (manifest.permissions !== undefined) {
    if (!Array.isArray(manifest.permissions) || manifest.permissions.some((p) => typeof p !== "string" || !p.trim())) {
      fail("permissions must be an array of non-empty strings", "permissions");
    }
  }
  if (manifest.skills !== undefined) {
    if (!Array.isArray(manifest.skills)) fail("skills must be an array", "skills");
    else {
      const seen = new Set();
      manifest.skills.forEach((skill, i) => {
        const entry = `skills[${i}]`;
        if (!isObj(skill)) {
          fail("skill must be an object", entry);
          return;
        }
        const name = str(skill.name);
        if (!name) fail("skill.name is required", entry);
        else if (seen.has(name)) fail(`duplicate skill '${name}'`, entry);
        else seen.add(name);
        if (!str(skill.content)) fail("skill.content is required (the instructions the agent receives)", entry);
      });
    }
  }
  if (manifest.mcpServers !== undefined) {
    if (!Array.isArray(manifest.mcpServers)) fail("mcpServers must be an array", "mcpServers");
    else {
      manifest.mcpServers.forEach((server, i) => {
        const entry = `mcpServers[${i}]`;
        if (!isObj(server)) {
          fail("mcp server must be an object", entry);
          return;
        }
        if (!str(server.registryName)) fail("mcp server registryName is required", entry);
        if (server.allowTools !== undefined && (!Array.isArray(server.allowTools) || server.allowTools.some((t) => typeof t !== "string" || !t.trim()))) {
          fail("allowTools must be an array of tool names", entry);
        }
      });
    }
  }
  // Composable ability kit surfaces (toolkit/components/dashboards). A manifest
  // that declares any delivery surface must also declare the host_mount faces
  // the host injects (theme/i18n/auth/tenancy/router).
  const kitSurfaces = [];
  for (const surface of ["toolkit", "components", "dashboards"]) {
    if (manifest[surface] === undefined) continue;
    if (!Array.isArray(manifest[surface])) {
      fail(`${surface} must be an array`, surface, "ABILITY_SURFACE_INVALID");
      continue;
    }
    if (manifest[surface].length > 0) kitSurfaces.push(surface);
    const seenSurfaceIds = new Set();
    manifest[surface].forEach((entry, i) => {
      const path = `${surface}[${i}]`;
      if (!isObj(entry)) {
        fail(`${surface} entry must be an object`, path, "ABILITY_SURFACE_INVALID");
        return;
      }
      const entryId = str(entry.id);
      if (!entryId) fail(`${surface} entry id is required`, path, "ABILITY_SURFACE_INVALID");
      else if (seenSurfaceIds.has(entryId)) fail(`duplicate ${surface} id '${entryId}'`, path, "ABILITY_SURFACE_INVALID");
      else seenSurfaceIds.add(entryId);
    });
  }
  if (kitSurfaces.length > 0) {
    if (!isObj(manifest.host_mount)) {
      fail(
        "ability with toolkit/components/dashboards must declare host_mount (theme/i18n/auth/tenancy/router)",
        "host_mount",
        "ABILITY_HOST_MOUNT_MISSING",
      );
    } else {
      for (const key of ["theme", "i18n", "auth", "tenancy", "router"]) {
        if (!str(manifest.host_mount[key])) {
          fail(`host_mount.${key} must be a non-empty host injection declaration`, `host_mount.${key}`, "ABILITY_HOST_MOUNT_INVALID");
        }
      }
    }
  }
  // 界面出口声明（可选块）：surfaces / widgets / actions 一律 fail-closed 校验。
  const iface = validateAbilityInterface(manifest);
  for (const err of iface.errors) errors.push(err);
  // 人类视图投影提示（可选块）：只约束展示文案形态，不影响机器语义。
  const presentation = validateAbilityPresentation(manifest.presentation);
  for (const err of presentation.errors) errors.push(err);

  const hasSkills = Array.isArray(manifest.skills) && manifest.skills.length > 0;
  const hasMcp = Array.isArray(manifest.mcpServers) && manifest.mcpServers.length > 0;
  const hasContract = isObj(manifest.contract) && Object.keys(manifest.contract).length > 0;
  const hasKitSurface = kitSurfaces.length > 0;
  if (!hasSkills && !hasMcp && !hasContract && !hasKitSurface) {
    fail(
      "ability must provide at least one contract, skill, mcpServers, toolkit, components or dashboards declaration",
      "skills",
      "ABILITY_EMPTY",
    );
  }
  return { ok: errors.length === 0, errors };
}

/** Normalize pack/agent abilityRefs from strings or ref objects. */
export function normalizeAbilityRefs(refs) {
  const out = [];
  const errors = [];
  if (refs === undefined || refs === null) return { ok: true, refs: out, errors };
  if (!Array.isArray(refs)) return { ok: false, refs: out, errors: [{ error: "abilityRefs must be an array" }] };
  refs.forEach((raw, i) => {
    const entry = `abilityRefs[${i}]`;
    let ref;
    if (typeof raw === "string") ref = { id: raw.trim(), range: "*", channel: null };
    else if (isObj(raw)) ref = { id: str(raw.id), range: str(raw.range) || "*", channel: str(raw.channel) || null };
    else {
      errors.push({ error: "ability reference must be a string or object", entry });
      return;
    }
    if (!ref.id || !ID_RE.test(ref.id)) {
      errors.push({ error: "ability reference id is invalid", entry });
      return;
    }
    if (ref.range && ref.range !== "*" && !/^[\x20-\x7E]+$/.test(ref.range)) {
      errors.push({ error: "ability reference range is invalid", entry });
      return;
    }
    if (ref.channel && !/^[a-z][a-z0-9_-]{0,31}$/.test(ref.channel)) {
      errors.push({ error: "ability reference channel is invalid", entry });
      return;
    }
    out.push(ref);
  });
  return { ok: errors.length === 0, refs: out, errors };
}

export function normalizePackAbilityRefs(manifest) {
  return normalizeAbilityRefs(manifest?.abilityRefs);
}

function normalizeLifecycleEntry(raw) {
  if (!isObj(raw)) return { status: "active", replacedBy: null };
  return {
    status: str(raw.status).toLowerCase() || "active",
    replacedBy: raw.replacedBy ?? null,
  };
}

function formatReplacedBy(replacedBy) {
  if (!replacedBy) return "";
  if (typeof replacedBy === "string") return replacedBy.trim();
  if (isObj(replacedBy) && replacedBy.abilityId && replacedBy.version) {
    return `${replacedBy.abilityId}@${replacedBy.version}`;
  }
  return String(replacedBy);
}

/**
 * Resolve bindings against a version catalog into an immutable mount snapshot.
 * `versionsById` maps ability id → array of full manifests (with version).
 * `lifecycleById` maps `"<id>@<version>"` → `{ status, replacedBy }`; versions
 * without an entry (or with status "active") are eligible for new resolution.
 */
function isinstanceRolloutVersion(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Deterministic 0..99 rollout bucket for an ability channel + cohort key.
 * FNV-1a over `${abilityId}:${channel}:${cohortKey}` so the same cohort key
 * always lands in the same bucket across processes and machines.
 */
export function abilityRolloutBucket({ abilityId, channel = "stable", cohortKey }) {
  const text = `${abilityId ?? ""}:${channel}:${cohortKey ?? ""}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 100;
}

export function resolveAbilityBindings({ bindings, versionsById, channelsById = {}, lifecycleById = {}, rolloutsById = {}, cohortKey = null, agentId = null, mode = "spawn", now = null } = {}) {
  const normalized = normalizeAbilityRefs(bindings);
  if (!normalized.ok) return { ok: false, errors: normalized.errors };
  const errors = [];
  const abilities = [];
  for (const binding of normalized.refs) {
    const all = Array.isArray(versionsById?.[binding.id]) ? versionsById[binding.id] : [];
    if (all.length === 0) {
      errors.push({ abilityId: binding.id, error: `ability '${binding.id}' is not published` });
      continue;
    }
    const lifecycleOf = (version) => normalizeLifecycleEntry(
      isObj(lifecycleById) ? lifecycleById[`${binding.id}@${version}`] : null,
    );
    let candidates = all.map((m) => m.version);
    // Channel narrowing: an explicit channel picks its recorded version if any;
    // otherwise '*' / range is applied across all published versions.
    const channel = binding.channel || "stable";
    const channelMap = channelsById?.[binding.id] || {};
    const pinnedChannel = channelMap[channel] ?? (channel !== "stable" ? channelMap.stable : undefined);
    if (!binding.range || binding.range === "*" || binding.range === "latest") {
      if (pinnedChannel) candidates = [pinnedChannel];
      const rollout = rolloutsById?.[binding.id]?.[channel];
      const effectiveCohort = cohortKey ?? agentId ?? null;
      const rolloutTarget = isinstanceRolloutVersion(rollout?.version) ? rollout.version : null;
      const rolloutBaseline = isinstanceRolloutVersion(rollout?.baselineVersion) ? rollout.baselineVersion : null;
      const rolloutPercent = Number(rollout?.percentage);
      if (
        rollout
        && rolloutTarget && rolloutBaseline
        && Number.isFinite(rolloutPercent) && rolloutPercent > 0 && rolloutPercent <= 100
        && lifecycleOf(rolloutTarget).status === "active"
        && lifecycleOf(rolloutBaseline).status === "active"
      ) {
        if (rolloutPercent >= 100) {
          candidates = [rolloutTarget];
        } else if (effectiveCohort) {
          const bucket = abilityRolloutBucket({ abilityId: binding.id, channel, cohortKey: effectiveCohort });
          candidates = [bucket < rolloutPercent ? rolloutTarget : rolloutBaseline];
        } else {
          candidates = [rolloutBaseline];
        }
      }
    }
    const activeCandidates = candidates.filter((version) => lifecycleOf(version).status === "active");
    const match = selectVersion(activeCandidates, binding.range || "*");
    const manifest = match ? all.find((m) => m.version === match) : null;
    if (!manifest) {
      const blockable = candidates
        .filter((version) => isValidSemver(version) && satisfiesRange(version, binding.range || "*"))
        .sort((a, b) => compareSemver(b, a))
        .find((version) => lifecycleOf(version).status !== "active");
      if (blockable) {
        const lifecycle = lifecycleOf(blockable);
        const target = formatReplacedBy(lifecycle.replacedBy);
        errors.push({
          abilityId: binding.id,
          version: blockable,
          range: binding.range || "*",
          channel,
          lifecycle: { status: lifecycle.status, replacedBy: lifecycle.replacedBy ?? null },
          replacedBy: lifecycle.replacedBy ?? null,
          error: `ability '${binding.id}@${blockable}' is ${lifecycle.status}${target ? `; replaced by ${target}` : ""}`,
        });
        continue;
      }
      errors.push({ abilityId: binding.id, range: binding.range || "*", channel, error: `no version of '${binding.id}' satisfies ${binding.range || "*"}` });
      continue;
    }
    abilities.push(manifest);
  }
  if (errors.length > 0) return { ok: false, errors };
  abilities.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const resolved = abilities.map((m) => ({
    id: m.id,
    version: m.version,
    digest: abilityDigest(m),
    name: m.name,
    description: m.description,
    contract: m.contract ?? null,
    skills: Array.isArray(m.skills) ? m.skills : [],
    mcpServers: Array.isArray(m.mcpServers) ? m.mcpServers : [],
    permissions: Array.isArray(m.permissions) ? m.permissions : [],
  }));
  const digest = sha256Hex(canonicalJson(resolved));
  return {
    ok: true,
    snapshot: {
      schema: ABILITY_MOUNT_SCHEMA,
      agentId: agentId || null,
      mode: mode === "resident" ? "resident" : "spawn",
      refs: normalized.refs,
      resolvedAt: now || null,
      digest,
      abilities: resolved,
    },
  };
}

// ── Ability version diff (ability-diff/1) ───────────────────────────────────
// Pure, deterministic comparison of two immutable manifests. It never mutates
// either input and is safe to compute on reads. Used by the registry diff / 版本升级
// impact preview surfaces; `warnings` are advisory and never gate channel moves
// (publish/lifecycle gates remain the authoritative gates).

function sortedUniqueStrings(values) {
  return [...new Set((Array.isArray(values) ? values : []).filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim()))].sort();
}

function diffStringSets(fromValues, toValues) {
  const from = new Set(fromValues);
  const to = new Set(toValues);
  return {
    added: [...to].filter((v) => !from.has(v)).sort(),
    removed: [...from].filter((v) => !to.has(v)).sort(),
  };
}

function manifestSkillMap(manifest) {
  const map = new Map();
  for (const skill of Array.isArray(manifest?.skills) ? manifest.skills : []) {
    if (!isObj(skill)) continue;
    const name = str(skill.name);
    if (name) map.set(name, typeof skill.content === "string" ? skill.content : "");
  }
  return map;
}

function manifestMcpMap(manifest) {
  const map = new Map();
  for (const server of Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : []) {
    if (!isObj(server)) continue;
    const name = str(server.registryName);
    if (!name) continue;
    map.set(name, {
      allowTools: sortedUniqueStrings(server.allowTools),
      required: server.required === true,
    });
  }
  return map;
}

function bumpKind(fromVersion, toVersion) {
  const a = parseSemver(fromVersion);
  const b = parseSemver(toVersion);
  if (!a || !b) return "unknown";
  if (b.major !== a.major) return "major";
  if (b.minor !== a.minor) return "minor";
  if (b.patch !== a.patch) return "patch";
  if (compareSemver(toVersion, fromVersion) !== 0) return "prerelease";
  return "none";
}

export function diffAbilityManifests(fromManifest, toManifest) {
  const from = isObj(fromManifest) ? fromManifest : {};
  const to = isObj(toManifest) ? toManifest : {};
  const fromVersion = str(from.version);
  const toVersion = str(to.version);
  const bump = bumpKind(fromVersion, toVersion);
  const warnings = [];

  const fromContract = isObj(from.contract) ? from.contract : {};
  const toContract = isObj(to.contract) ? to.contract : {};
  const contractFieldKeys = [...new Set([...Object.keys(fromContract), ...Object.keys(toContract)])].sort();
  const contractFields = [];
  for (const field of contractFieldKeys) {
    const before = Object.hasOwn(fromContract, field) ? fromContract[field] : null;
    const after = Object.hasOwn(toContract, field) ? toContract[field] : null;
    if (canonicalJson(before) !== canonicalJson(after)) contractFields.push({ field, from: before, to: after });
  }

  const fromSkills = manifestSkillMap(from);
  const toSkills = manifestSkillMap(to);
  const skillsAdded = [...toSkills.keys()].filter((name) => !fromSkills.has(name)).sort();
  const skillsRemoved = [...fromSkills.keys()].filter((name) => !toSkills.has(name)).sort();
  const skillsChanged = [...toSkills.keys()].filter((name) => fromSkills.has(name) && fromSkills.get(name) !== toSkills.get(name)).sort();
  const skillsUnchangedCount = [...toSkills.keys()].filter((name) => fromSkills.has(name) && fromSkills.get(name) === toSkills.get(name)).length;

  const fromMcp = manifestMcpMap(from);
  const toMcp = manifestMcpMap(to);
  const mcpAdded = [...toMcp.entries()].filter(([name]) => !fromMcp.has(name)).map(([registryName, value]) => ({ registryName, ...value })).sort((a, b) => a.registryName.localeCompare(b.registryName));
  const mcpRemoved = [...fromMcp.entries()].filter(([name]) => !toMcp.has(name)).map(([registryName, value]) => ({ registryName, ...value })).sort((a, b) => a.registryName.localeCompare(b.registryName));
  const mcpChanged = [];
  let mcpUnchangedCount = 0;
  for (const [registryName, next] of toMcp.entries()) {
    const prev = fromMcp.get(registryName);
    if (!prev) continue;
    const toolsDiff = diffStringSets(prev.allowTools, next.allowTools);
    const requiredChanged = prev.required !== next.required;
    if (toolsDiff.added.length || toolsDiff.removed.length || requiredChanged) {
      mcpChanged.push({
        registryName,
        allowToolsAdded: toolsDiff.added,
        allowToolsRemoved: toolsDiff.removed,
        requiredFrom: prev.required,
        requiredTo: next.required,
      });
    } else {
      mcpUnchangedCount += 1;
    }
  }
  mcpChanged.sort((a, b) => a.registryName.localeCompare(b.registryName));

  const permissionsDiff = diffStringSets(
    sortedUniqueStrings(from.permissions),
    sortedUniqueStrings(to.permissions),
  );

  const metadataFields = [];
  for (const key of ["name", "description", "owner", "domain", "i18n"]) {
    const before = from[key] ?? null;
    const after = to[key] ?? null;
    if (canonicalJson(before) !== canonicalJson(after)) metadataFields.push(key);
  }

  const compatibilityDeclared = to.compatibility?.breaking === true;
  const compatibilityPreviouslyDeclared = from.compatibility?.breaking === true;
  const semverMajor = bump === "major";
  if (semverMajor) warnings.push({ code: "major_version_bump", message: `major version ${fromVersion || "?"} → ${toVersion || "?"}` });
  if (compatibilityDeclared) {
    const notes = str(to.compatibility?.notes);
    warnings.push({ code: "breaking_change_declared", message: notes || "target declares compatibility.breaking=true" });
  }
  if (semverMajor && !compatibilityDeclared) {
    warnings.push({ code: "major_without_breaking_declaration", message: "major bump without compatibility.breaking=true would be rejected by publish" });
  }
  if (contractFields.length > 0) warnings.push({ code: "contract_changed", message: `contract changed: ${contractFields.map((f) => f.field).join(", ")}` });
  if (skillsRemoved.length > 0) warnings.push({ code: "skills_removed", message: `skills removed: ${skillsRemoved.join(", ")}` });
  if (skillsChanged.length > 0) warnings.push({ code: "skills_content_changed", message: `skill content changed: ${skillsChanged.join(", ")}` });
  if (mcpAdded.some((s) => s.required)) warnings.push({ code: "mcp_required_added", message: `required MCP added: ${mcpAdded.filter((s) => s.required).map((s) => s.registryName).join(", ")}` });
  if (mcpRemoved.length > 0) warnings.push({ code: "mcp_removed", message: `MCP removed: ${mcpRemoved.map((s) => s.registryName).join(", ")}` });
  if (permissionsDiff.added.length > 0) warnings.push({ code: "permissions_added", message: `permissions added: ${permissionsDiff.added.join(", ")}` });

  return {
    schema: "ability-diff/1",
    abilityId: str(to.id) || str(from.id) || null,
    fromVersion: fromVersion || null,
    toVersion: toVersion || null,
    bump,
    changed: contractFields.length > 0
      || skillsAdded.length > 0 || skillsRemoved.length > 0 || skillsChanged.length > 0
      || mcpAdded.length > 0 || mcpRemoved.length > 0 || mcpChanged.length > 0
      || permissionsDiff.added.length > 0 || permissionsDiff.removed.length > 0
      || metadataFields.length > 0,
    breaking: {
      declared: compatibilityDeclared,
      previouslyDeclared: compatibilityPreviouslyDeclared,
      semverMajor,
      notes: typeof to.compatibility?.notes === "string" ? to.compatibility.notes : null,
    },
    contract: { changed: contractFields.length > 0, fields: contractFields },
    skills: {
      added: skillsAdded,
      removed: skillsRemoved,
      changed: skillsChanged,
      unchangedCount: skillsUnchangedCount,
    },
    mcpServers: {
      added: mcpAdded,
      removed: mcpRemoved,
      changed: mcpChanged,
      unchangedCount: mcpUnchangedCount,
    },
    permissions: permissionsDiff,
    metadata: { changedFields: metadataFields },
    changedSections: {
      contract: contractFields.length > 0,
      skills: skillsAdded.length > 0 || skillsRemoved.length > 0 || skillsChanged.length > 0,
      mcpServers: mcpAdded.length > 0 || mcpRemoved.length > 0 || mcpChanged.length > 0,
      permissions: permissionsDiff.added.length > 0 || permissionsDiff.removed.length > 0,
      metadata: metadataFields.length > 0,
    },
    warnings,
  };
}
