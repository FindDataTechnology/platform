// Tide development-mode marketplace primitives.
//
// A registry is a static JSON index (`tide-development-mode-registry/1`) whose
// entries point at `tide-development-mode-bundle/1` files. This module handles
// registry validation, semver-ish constraints, sha256 + optional Ed25519
// signature verification, recursive mode dependency resolution and object
// template precondition checks. Network/file transport stays thin so the CLI
// and tests share one implementation.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MODE_REGISTRY_SCHEMA = "tide-development-mode-registry/1";
export const MODE_BUNDLE_SCHEMA = "tide-development-mode-bundle/1";

const MODE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TEMPLATE_ID_RE = /^[a-z0-9][a-z0-9-]{0,95}$/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/;
const MAX_ENTRIES = 500;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function sha256Hex(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function parseSemver(version) {
  const m = SEMVER_RE.exec(text(version));
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  return 0;
}

function satisfiesSingle(version, clause) {
  const v = parseSemver(version);
  if (!v) return false;
  const raw = text(clause) || "*";
  if (raw === "*" || raw === "latest") return true;
  const operator = /^(>=|<=|>|<|\^|~|=)?\s*(.+)$/.exec(raw);
  if (!operator) return false;
  const op = operator[1] || "";
  const target = parseSemver(operator[2]);
  if (!target) return false;
  const cmp = compareSemver(`${v.major}.${v.minor}.${v.patch}`, `${target.major}.${target.minor}.${target.patch}`);
  if (op === "=") return cmp === 0;
  if (op === ">=") return cmp >= 0;
  if (op === "<=") return cmp <= 0;
  if (op === ">") return cmp > 0;
  if (op === "<") return cmp < 0;
  if (op === "^") {
    if (v.major !== target.major) return false;
    if (target.major === 0) {
      if (v.minor !== target.minor) return false;
      if (target.minor === 0) return v.patch >= target.patch;
    }
    return cmp >= 0;
  }
  if (op === "~") return v.major === target.major && v.minor === target.minor && cmp >= 0;
  return cmp === 0;
}

export function satisfiesVersion(version, range) {
  const raw = text(range) || "*";
  return raw.split("||").some((orPart) => {
    const clauses = orPart.trim().split(/\s+/).filter(Boolean);
    if (!clauses.length) return true;
    return clauses.every((clause) => satisfiesSingle(version, clause));
  });
}

function normalizeDependencyList(raw, { kind, errors, prefix }) {
  if (raw === undefined) return [];
  const items = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : null;
  if (!items) {
    errors.push(`${prefix}.${kind} must be an array of dependencies`);
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const item of items) {
    let id = "";
    let version = "*";
    if (typeof item === "string") {
      const [rawId, rawVer] = item.split("@");
      id = text(rawId);
      if (rawVer) version = text(rawVer) || "*";
    } else if (isPlainObject(item)) {
      id = text(item.id);
      version = item.version === undefined ? "*" : text(item.version) || "*";
    }
    const re = kind === "templates" ? TEMPLATE_ID_RE : MODE_ID_RE;
    if (!re.test(id)) {
      errors.push(`${prefix}.${kind} contains invalid id: ${JSON.stringify(id)}`);
      continue;
    }
    const key = `${id}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, version });
  }
  return out;
}

export function normalizeRegistry(raw) {
  const errors = [];
  if (!isPlainObject(raw)) {
    const err = new Error("mode registry must be a JSON object");
    err.code = "MODE_REGISTRY_INVALID";
    throw err;
  }
  if (raw.schema !== MODE_REGISTRY_SCHEMA) {
    errors.push(`registry.schema must be ${MODE_REGISTRY_SCHEMA} (got ${JSON.stringify(raw.schema)})`);
  }
  const rawModes = Array.isArray(raw.modes) ? raw.modes : [];
  if (!Array.isArray(raw.modes)) errors.push("registry.modes must be an array");
  if (rawModes.length > MAX_ENTRIES) errors.push(`registry.modes must contain at most ${MAX_ENTRIES} entries`);
  const modes = [];
  for (let i = 0; i < rawModes.length; i += 1) {
    const item = rawModes[i];
    const prefix = `registry.modes[${i}]`;
    if (!isPlainObject(item)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }
    const id = text(item.id);
    if (!MODE_ID_RE.test(id)) errors.push(`${prefix}.id must match ${MODE_ID_RE}`);
    const version = text(item.version);
    if (!parseSemver(version)) errors.push(`${prefix}.version must be semver (x.y.z)`);
    const name = text(item.name) || id;
    const description = text(item.description);
    if (description.length > 1000) errors.push(`${prefix}.description is too long (max 1000 chars)`);
    const bundleUrl = text(item.bundleUrl);
    if (!bundleUrl) errors.push(`${prefix}.bundleUrl must be a non-empty string`);
    const sha256 = text(item.sha256).toLowerCase();
    if (sha256 && !/^[a-f0-9]{64}$/.test(sha256)) errors.push(`${prefix}.sha256 must be 64 hex chars when provided`);
    const signature = text(item.signature);
    if (signature && !/^[A-Za-z0-9+/=]+$/.test(signature)) errors.push(`${prefix}.signature must be base64 when provided`);
    const keyId = text(item.keyId) || null;
    const dependencies = isPlainObject(item.dependencies) ? item.dependencies : {};
    const modeDeps = normalizeDependencyList(dependencies.modes, { kind: "modes", errors, prefix: `${prefix}.dependencies` });
    const templateDeps = normalizeDependencyList(dependencies.templates, { kind: "templates", errors, prefix: `${prefix}.dependencies` });
    const bundledTemplates = [];
    if (item.bundledTemplates !== undefined) {
      if (!Array.isArray(item.bundledTemplates)) {
        errors.push(`${prefix}.bundledTemplates must be an array`);
      } else {
        for (let j = 0; j < item.bundledTemplates.length; j += 1) {
          const asset = item.bundledTemplates[j];
          const ap = `${prefix}.bundledTemplates[${j}]`;
          if (!isPlainObject(asset)) { errors.push(`${ap} must be an object`); continue; }
          const aid = text(asset.id);
          if (!TEMPLATE_ID_RE.test(aid)) errors.push(`${ap}.id must match ${TEMPLATE_ID_RE}`);
          const av = text(asset.version);
          if (!parseSemver(av)) errors.push(`${ap}.version must be semver (x.y.z)`);
          const ad = text(asset.digest).toLowerCase();
          if (ad && !/^sha256:[a-f0-9]{64}$/.test(ad)) errors.push(`${ap}.digest must be sha256 when provided`);
          bundledTemplates.push({ id: aid, version: av, ...(ad ? { digest: ad } : {}) });
        }
      }
    }
    modes.push({
      id,
      name,
      version,
      description,
      bundleUrl,
      ...(sha256 ? { sha256 } : {}),
      ...(signature ? { signature } : {}),
      ...(keyId ? { keyId } : {}),
      ...(text(item.publishedAt) ? { publishedAt: text(item.publishedAt) } : {}),
      dependencies: { modes: modeDeps, templates: templateDeps },
      ...(bundledTemplates.length ? { bundledTemplates } : {}),
    });
  }
  if (errors.length) {
    const err = new Error(errors.join("; "));
    err.code = "MODE_REGISTRY_INVALID";
    err.details = { errors };
    throw err;
  }
  return {
    schema: MODE_REGISTRY_SCHEMA,
    name: text(raw.name) || "tide-modes",
    updatedAt: text(raw.updatedAt) || null,
    modes,
  };
}

export function emptyRegistry() {
  return { schema: MODE_REGISTRY_SCHEMA, name: "tide-modes", updatedAt: null, modes: [] };
}

function isHttpUrl(value) {
  return /^https?:\/\//i.test(text(value));
}

export async function readRegistry(source, { fetchImpl = globalThis.fetch } = {}) {
  const src = text(source);
  if (!src) {
    const err = new Error("mode registry source is required (--registry <url|file>)");
    err.code = "USAGE";
    throw err;
  }
  let rawText;
  if (isHttpUrl(src)) {
    if (typeof fetchImpl !== "function") {
      const err = new Error("fetch is unavailable for remote mode registry");
      err.code = "MODE_REGISTRY_FETCH_UNAVAILABLE";
      throw err;
    }
    const res = await fetchImpl(src, { signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(15000) : undefined });
    if (!res.ok) {
      const err = new Error(`mode registry fetch failed: HTTP ${res.status}`);
      err.code = "MODE_REGISTRY_FETCH_FAILED";
      err.details = { source: src, status: res.status };
      throw err;
    }
    rawText = await res.text();
  } else {
    const file = path.resolve(src);
    try { rawText = fs.readFileSync(file, "utf8"); } catch (err) {
      const wrapped = new Error(`cannot read mode registry ${file}: ${err?.message ?? err}`);
      wrapped.code = "MODE_REGISTRY_UNREADABLE";
      throw wrapped;
    }
  }
  let parsed;
  try { parsed = JSON.parse(rawText); } catch (err) {
    const wrapped = new Error(`mode registry is not valid JSON: ${err?.message ?? err}`);
    wrapped.code = "MODE_REGISTRY_INVALID";
    throw wrapped;
  }
  return { source: src, registry: normalizeRegistry(parsed) };
}

export function resolveAssetSource(registrySource, asset) {
  const raw = text(asset);
  if (!raw) return "";
  if (isHttpUrl(raw) || path.isAbsolute(raw)) return raw;
  if (isHttpUrl(registrySource)) return new URL(raw, registrySource.endsWith("/") ? registrySource : registrySource.replace(/[^/]*$/, "")).toString();
  return path.resolve(path.dirname(path.resolve(registrySource)), raw);
}

export async function readAssetBytes(registrySource, asset, { fetchImpl = globalThis.fetch } = {}) {
  const source = resolveAssetSource(registrySource, asset);
  if (isHttpUrl(source)) {
    if (typeof fetchImpl !== "function") {
      const err = new Error("fetch is unavailable for remote mode bundle");
      err.code = "MODE_BUNDLE_FETCH_UNAVAILABLE";
      throw err;
    }
    const res = await fetchImpl(source, { signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(30000) : undefined });
    if (!res.ok) {
      const err = new Error(`mode bundle fetch failed: HTTP ${res.status}`);
      err.code = "MODE_BUNDLE_FETCH_FAILED";
      err.details = { source, status: res.status };
      throw err;
    }
    return { source, buffer: Buffer.from(await res.arrayBuffer()) };
  }
  try {
    return { source, buffer: fs.readFileSync(source) };
  } catch (err) {
    const wrapped = new Error(`cannot read mode bundle ${source}: ${err?.message ?? err}`);
    wrapped.code = "MODE_BUNDLE_UNREADABLE";
    throw wrapped;
  }
}

export function selectRegistryEntry(registry, id, versionRange = "*") {
  const matches = (registry?.modes ?? []).filter((m) => m.id === id && satisfiesVersion(m.version, versionRange));
  matches.sort((a, b) => compareSemver(b.version, a.version));
  return matches[0] ?? null;
}

export function availableRegistryVersions(registry, id) {
  return (registry?.modes ?? []).filter((m) => m.id === id).map((m) => m.version).sort((a, b) => compareSemver(b.version, a.version));
}

export function loadPublicKeys({ publicKeyFile = null, keyId = null, keys = [] } = {}) {
  const out = {};
  const add = (id, pem) => {
    try {
      const key = crypto.createPublicKey(pem);
      if (id) out[id] = key;
      else out.default = key;
    } catch (err) {
      const wrapped = new Error(`invalid public key${id ? ` for ${id}` : ""}: ${err?.message ?? err}`);
      wrapped.code = "MODE_SIGNATURE_KEY_INVALID";
      throw wrapped;
    }
  };
  if (publicKeyFile) add(keyId || "default", fs.readFileSync(path.resolve(publicKeyFile), "utf8"));
  for (const item of Array.isArray(keys) ? keys : []) {
    if (typeof item === "string") add(keyId || "default", item);
    else if (isPlainObject(item)) add(text(item.keyId) || keyId || "default", item.pem ?? item.publicKey);
  }
  return out;
}

export function verifyBundleSignature(buffer, entry, { publicKeys = {}, requireSignature = false } = {}) {
  const signature = text(entry?.signature);
  if (!signature) {
    if (requireSignature) {
      const err = new Error(`mode entry ${entry?.id ?? "?"}@${entry?.version ?? "?"} is unsigned but --require-signature is set`);
      err.code = "MODE_SIGNATURE_MISSING";
      throw err;
    }
    return { verified: false, status: "unsigned", keyId: null };
  }
  const wantedKeyId = text(entry.keyId) || null;
  const keys = publicKeys && typeof publicKeys === "object" ? publicKeys : {};
  let key = null;
  let resolvedKeyId = null;
  if (wantedKeyId && keys[wantedKeyId]) { key = keys[wantedKeyId]; resolvedKeyId = wantedKeyId; }
  else if (!wantedKeyId && keys.default) { key = keys.default; resolvedKeyId = "default"; }
  else if (!wantedKeyId) {
    const names = Object.keys(keys);
    if (names.length === 1) { key = keys[names[0]]; resolvedKeyId = names[0]; }
  }
  if (!key) {
    const err = new Error(`public key missing for signed mode entry ${entry?.id ?? "?"}@${entry?.version ?? "?"}${wantedKeyId ? ` (keyId=${wantedKeyId})` : ""}`);
    err.code = "MODE_SIGNATURE_KEY_MISSING";
    throw err;
  }
  let ok = false;
  try {
    ok = crypto.verify(null, buffer, key, Buffer.from(signature, "base64"));
  } catch (err) {
    const wrapped = new Error(`mode bundle signature verification failed: ${err?.message ?? err}`);
    wrapped.code = "MODE_SIGNATURE_INVALID";
    throw wrapped;
  }
  if (!ok) {
    const err = new Error(`mode bundle signature is invalid for ${entry?.id ?? "?"}@${entry?.version ?? "?"}`);
    err.code = "MODE_SIGNATURE_INVALID";
    throw err;
  }
  return { verified: true, status: "verified", keyId: resolvedKeyId };
}

export function verifyAndParseBundle(buffer, entry, { publicKeys = {}, requireSignature = false } = {}) {
  const digest = sha256Hex(buffer);
  if (entry.sha256 && entry.sha256 !== digest) {
    const err = new Error(`mode bundle sha256 mismatch for ${entry.id}@${entry.version}: expected ${entry.sha256}, got ${digest}`);
    err.code = "MODE_BUNDLE_CHECKSUM_MISMATCH";
    err.details = { expected: entry.sha256, actual: digest };
    throw err;
  }
  const signature = verifyBundleSignature(buffer, entry, { publicKeys, requireSignature });
  let bundle;
  try { bundle = JSON.parse(buffer.toString("utf8")); } catch (err) {
    const wrapped = new Error(`mode bundle is not valid JSON: ${err?.message ?? err}`);
    wrapped.code = "MODE_BUNDLE_INVALID";
    throw wrapped;
  }
  if (!isPlainObject(bundle) || bundle.schema !== MODE_BUNDLE_SCHEMA) {
    const err = new Error(`unsupported mode bundle schema: ${bundle?.schema ?? "missing"}`);
    err.code = "MODE_BUNDLE_INVALID";
    throw err;
  }
  let manifest;
  try { manifest = JSON.parse(bundle.files?.["mode.json"] ?? ""); } catch { manifest = null; }
  if (!isPlainObject(manifest)) {
    const err = new Error("mode bundle mode.json is missing or invalid");
    err.code = "MODE_BUNDLE_INVALID";
    throw err;
  }
  const bundleId = text(bundle.modeId) || text(manifest.id);
  if (bundleId !== entry.id) {
    const err = new Error(`mode bundle id mismatch: registry ${entry.id}, bundle ${bundleId || "(missing)"}`);
    err.code = "MODE_BUNDLE_ID_MISMATCH";
    throw err;
  }
  const bundleVersion = text(bundle.version) || text(manifest.version);
  if (entry.version && bundleVersion && bundleVersion !== entry.version) {
    const err = new Error(`mode bundle version mismatch: registry ${entry.version}, bundle ${bundleVersion}`);
    err.code = "MODE_BUNDLE_VERSION_MISMATCH";
    throw err;
  }
  return { bundle, manifest, integrity: { sha256: digest, signature: signature.status, keyId: signature.keyId } };
}

export function templateExists(repoRoot, id, version = "*") {
  const registryFile = path.join(repoRoot, "objects", "registry", "index.json");
  try {
    const registry = JSON.parse(fs.readFileSync(registryFile, "utf8"));
    const versions = registry?.templates?.[id];
    if (versions && typeof versions === "object" && Object.keys(versions).some((v) => satisfiesVersion(v, version))) return true;
  } catch { /* fall through to directory check */ }
  const dir = path.join(repoRoot, "objects", "templates", id);
  try {
    return fs.readdirSync(dir).some((v) => satisfiesVersion(v, version));
  } catch {
    return false;
  }
}

/**
 * Compute the install order (dependencies first, target last). Existing
 * installed modes satisfying a dependency range are treated as satisfied;
 * templates must already exist in the repo.
 */
export function resolveInstallPlan({ registry, id, version = "*", installedModes = {}, repoRoot = null }) {
  const errors = [];
  const plan = [];
  const chosen = new Map();
  const visiting = new Set();
  const visit = (modeId, range, chain) => {
    if (chosen.has(modeId)) {
      const prev = chosen.get(modeId);
      if (!satisfiesVersion(prev.version, range)) {
        errors.push(`mode dependency conflict for ${modeId}: selected ${prev.version}, but ${range} required via ${chain.join(" -> ")}`);
      }
      return;
    }
    const localVersion = modeId !== id ? installedModes[modeId]?.version ?? null : null;
    if (localVersion && satisfiesVersion(localVersion, range)) {
      chosen.set(modeId, { id: modeId, version: localVersion, local: true });
      return;
    }
    if (visiting.has(modeId)) {
      errors.push(`mode dependency cycle: ${[...chain, modeId].join(" -> ")}`);
      return;
    }
    const entry = selectRegistryEntry(registry, modeId, range);
    if (!entry) {
      errors.push(`mode dependency missing in registry: ${modeId}@${range} (via ${chain.join(" -> ") || "root"})`);
      return;
    }
    visiting.add(modeId);
    for (const dep of entry.dependencies?.modes ?? []) {
      visit(dep.id, dep.version, [...chain, `${modeId}@${entry.version}`]);
    }
    for (const dep of entry.dependencies?.templates ?? []) {
      if (repoRoot && !templateExists(repoRoot, dep.id, dep.version)) {
        const bundled = (Array.isArray(entry.bundledTemplates) ? entry.bundledTemplates : [])
          .some((asset) => asset.id === dep.id && satisfiesVersion(asset.version, dep.version));
        if (!bundled) {
          errors.push(`object template dependency missing: ${dep.id}@${dep.version} (required by ${modeId}@${entry.version}; not bundled in mode package)`);
        }
      }
    }
    visiting.delete(modeId);
    chosen.set(modeId, entry);
    plan.push(entry);
  };
  visit(id, version, []);
  if (errors.length) {
    const err = new Error(errors.join("; "));
    err.code = errors.some((e) => e.startsWith("object template dependency missing")) ? "MODE_TEMPLATE_DEPENDENCY_MISSING" : errors.some((e) => e.startsWith("mode dependency conflict")) ? "MODE_DEPENDENCY_CONFLICT" : "MODE_DEPENDENCY_MISSING";
    err.details = { errors, id, version };
    throw err;
  }
  return { id, version, entries: plan };
}

export function checkModeUpdates({ registry, installedModes = [] }) {
  const updates = [];
  const upToDate = [];
  for (const installed of installedModes) {
    const id = text(installed?.id);
    const currentVersion = text(installed?.version);
    if (!id || !parseSemver(currentVersion)) continue;
    const latest = selectRegistryEntry(registry, id, "*");
    if (!latest) continue;
    if (compareSemver(latest.version, currentVersion) > 0) {
      updates.push({ id, currentVersion, latestVersion: latest.version, entry: latest });
    } else {
      upToDate.push({ id, currentVersion, latestVersion: latest.version });
    }
  }
  return { updates, upToDate };
}

function dependenciesOfBundle(bundle, manifest) {
  const modes = [];
  const seenModes = new Set();
  const addMode = (id, version) => {
    const mode = text(id);
    if (!MODE_ID_RE.test(mode)) return;
    const key = `${mode}@${text(version) || "*"}`;
    if (seenModes.has(key) || mode === text(manifest?.id)) return;
    seenModes.add(key);
    modes.push({ id: mode, version: text(version) || "*" });
  };
  if (text(manifest?.extends)) addMode(manifest.extends, manifest.extendsVersion ?? "*");
  for (const dep of Array.isArray(manifest?.dependencies?.modes) ? manifest.dependencies.modes : []) {
    if (typeof dep === "string") {
      const [mid, ver] = dep.split("@");
      addMode(mid, ver ?? "*");
    } else if (isPlainObject(dep)) addMode(dep.id, dep.version ?? "*");
  }
  const templates = [];
  const seenTemplates = new Set();
  const addTemplate = (id, version) => {
    const tid = text(id);
    if (!TEMPLATE_ID_RE.test(tid)) return;
    const key = `${tid}@${text(version) || "*"}`;
    if (seenTemplates.has(key)) return;
    seenTemplates.add(key);
    templates.push({ id: tid, version: text(version) || "*" });
  };
  for (const doc of Array.isArray(bundle?.references?.documents) ? bundle.references.documents : []) {
    if (doc?.template?.id) addTemplate(doc.template.id, doc.template.version ?? "*");
  }
  for (const dep of Array.isArray(manifest?.dependencies?.templates) ? manifest.dependencies.templates : []) {
    if (typeof dep === "string") {
      const [tid, ver] = dep.split("@");
      addTemplate(tid, ver ?? "*");
    } else if (isPlainObject(dep)) addTemplate(dep.id, dep.version ?? "*");
  }
  return { modes, templates };
}

/**
 * Write a bundle into a file-based mode registry and add/replace its entry.
 * Signing is optional: when `privateKeyPem` is given the raw bundle bytes are
 * signed with Ed25519 and the base64 signature is recorded in the index.
 */
export function publishBundleToRegistry({
  bundle,
  outDir,
  baseUrl = null,
  privateKeyPem = null,
  keyId = null,
  now = Date.now(),
} = {}) {
  if (!isPlainObject(bundle) || bundle.schema !== MODE_BUNDLE_SCHEMA) {
    const err = new Error(`unsupported mode bundle schema: ${bundle?.schema ?? "missing"}`);
    err.code = "MODE_BUNDLE_INVALID";
    throw err;
  }
  const manifest = JSON.parse(bundle.files?.["mode.json"] ?? "{}");
  const id = text(bundle.modeId) || text(manifest.id);
  const version = text(bundle.version) || text(manifest.version);
  if (!MODE_ID_RE.test(id)) throw Object.assign(new Error("bundle requires a valid mode id"), { code: "MODE_BUNDLE_INVALID" });
  if (!parseSemver(version)) throw Object.assign(new Error(`bundle requires a semver version (got ${JSON.stringify(version)})`), { code: "MODE_BUNDLE_INVALID" });
  const root = path.resolve(outDir);
  const rel = `bundles/${id}-${version}.tide-mode.json`;
  const bundleFile = path.join(root, rel);
  fs.mkdirSync(path.dirname(bundleFile), { recursive: true });
  const serialized = `${JSON.stringify(bundle, null, 2)}\n`;
  const buffer = Buffer.from(serialized, "utf8");
  fs.writeFileSync(bundleFile, buffer);
  let signature = null;
  if (privateKeyPem) {
    let key;
    try { key = crypto.createPrivateKey(privateKeyPem); } catch (err) {
      throw Object.assign(new Error(`invalid private key for signing: ${err?.message ?? err}`), { code: "MODE_SIGNATURE_KEY_INVALID" });
    }
    signature = crypto.sign(null, buffer, key).toString("base64");
  }
  const indexFile = path.join(root, "index.json");
  let registry = emptyRegistry();
  if (fs.existsSync(indexFile)) {
    registry = normalizeRegistry(JSON.parse(fs.readFileSync(indexFile, "utf8")));
  }
  const deps = dependenciesOfBundle(bundle, manifest);
  const bundledTemplates = (Array.isArray(bundle.objectTemplates) ? bundle.objectTemplates : [])
    .filter((asset) => isPlainObject(asset) && text(asset.id) && text(asset.version))
    .map((asset) => ({
      id: text(asset.id),
      version: text(asset.version),
      ...(text(asset.digest) ? { digest: text(asset.digest) } : {}),
    }));
  const normalizedBase = baseUrl ? String(baseUrl).replace(/\/+$/, "") : null;
  const entry = {
    id,
    name: text(manifest.name) || id,
    version,
    description: text(manifest.description),
    bundleUrl: normalizedBase ? `${normalizedBase}/${rel}` : rel,
    sha256: sha256Hex(buffer),
    ...(signature ? { signature, ...(keyId || privateKeyPem ? { keyId: keyId || "default" } : {}) } : {}),
    publishedAt: new Date(now).toISOString(),
    dependencies: deps,
    ...(bundledTemplates.length ? { bundledTemplates } : {}),
  };
  registry.modes = [...registry.modes.filter((m) => !(m.id === id && m.version === version)), entry];
  registry.updatedAt = new Date(now).toISOString();
  fs.writeFileSync(indexFile, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  return { id, version, bundleFile, bundleUrl: entry.bundleUrl, sha256: entry.sha256, signature: signature ? "signed" : "unsigned", keyId: entry.keyId ?? null, dependencies: deps, indexFile, fileCount: Object.keys(bundle.files ?? {}).length, bytes: buffer.length };
}

export default {
  MODE_REGISTRY_SCHEMA,
  MODE_BUNDLE_SCHEMA,
  sha256Hex,
  compareSemver,
  satisfiesVersion,
  normalizeRegistry,
  emptyRegistry,
  readRegistry,
  resolveAssetSource,
  readAssetBytes,
  selectRegistryEntry,
  availableRegistryVersions,
  loadPublicKeys,
  verifyBundleSignature,
  verifyAndParseBundle,
  templateExists,
  resolveInstallPlan,
  checkModeUpdates,
  publishBundleToRegistry,
};
