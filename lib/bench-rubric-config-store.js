// ── Per-domain bench evaluation config store ─────────────────────────────────
//
// Pure rules live in lib/bench-rubric-config.js; this is the persistence layer
// so per-domain rubric / prompt / temperature survive across MCP calls and stay
// isolated: one slot per domain (legal / gov / ontology), updating one never
// rewrites another.
//
//   BENCH_DOMAIN_CONFIG   explicit config file path
//                         (default ~/.facet/bench-domain-config.json)
//
// File shape:
//   { schema: "bench-domain-config-store/v1",
//     domains: { legal: {...}, gov: {...}, ontology: {...} } }
//
// Honest failures: a corrupt store throws instead of being reset to empty
// (silently dropping a domain's rubric config would let the wrong standard run).
// A missing file is a real empty store.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BENCH_DOMAINS,
} from "./bench-batch-list.js";
import {
  DOMAIN_CONFIG_STORE_SCHEMA,
  domainConfigView,
  emptyDomainConfig,
  mergeDomainEvalConfig,
  normalizeConfigDomain,
  normalizeDomainConfigInput,
  normalizeDomainConfigStoreDoc,
  normalizeStoredDomainConfig,
} from "./bench-rubric-config.js";

export const BENCH_DOMAIN_CONFIG_ENV = "BENCH_DOMAIN_CONFIG";
export const DEFAULT_DOMAIN_CONFIG_RELATIVE_PATH = path.join(
  ".facet",
  "bench-domain-config.json",
);

/**
 * Resolve the config file path. Accepts a string path or `{ path?, env? }`.
 * Explicit path > env BENCH_DOMAIN_CONFIG > HOME default.
 */
export function resolveDomainConfigPath(opts = {}) {
  if (typeof opts === "string") {
    const p = opts.trim();
    if (p) return path.resolve(p);
  }
  const options = opts && typeof opts === "object" ? opts : {};
  const env = options.env ?? process.env;
  const explicit = String(
    options.path ??
      options.configPath ??
      env?.[BENCH_DOMAIN_CONFIG_ENV] ??
      "",
  ).trim();
  if (explicit) return path.resolve(explicit);
  const home = String(env?.HOME || os.homedir());
  return path.join(home, DEFAULT_DOMAIN_CONFIG_RELATIVE_PATH);
}

/** Read and normalise the store. Missing file → empty; malformed → throw. */
export function readDomainConfigDoc(opts = {}) {
  const file = resolveDomainConfigPath(opts);
  if (!fs.existsSync(file)) {
    return { schema: DOMAIN_CONFIG_STORE_SCHEMA, domains: {} };
  }
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new Error(
      `bench domain config store unreadable at ${file}: ${err?.message || err}`,
    );
  }
  if (!text.trim()) {
    return { schema: DOMAIN_CONFIG_STORE_SCHEMA, domains: {} };
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `bench domain config store at ${file} is not valid JSON: ${err?.message || err}`,
    );
  }
  try {
    return normalizeDomainConfigStoreDoc(doc);
  } catch (err) {
    throw new Error(
      `bench domain config store at ${file} is invalid: ${err?.message || err}`,
    );
  }
}

function writeDomainConfigDoc(doc, opts = {}) {
  const file = resolveDomainConfigPath(opts);
  const normalized = normalizeDomainConfigStoreDoc(doc);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best-effort cleanup only; surface the original write failure
    }
    throw err;
  }
  return { doc: normalized, path: file };
}

/** List all three domains' config views (unconfigured slots stay visible). */
export function listDomainEvalConfigs(opts = {}) {
  const file = resolveDomainConfigPath(opts);
  const doc = readDomainConfigDoc({ path: file });
  const rawAll = BENCH_DOMAINS.map(
    (domain) => doc.domains[domain] ?? emptyDomainConfig(domain),
  );
  const domains = BENCH_DOMAINS.map((_, index) =>
    domainConfigView(rawAll[index], { allConfigs: rawAll }),
  );
  const byDomain = Object.fromEntries(domains.map((view) => [view.domain, view]));
  return {
    schema: DOMAIN_CONFIG_STORE_SCHEMA,
    path: file,
    count: domains.filter((view) => view.configured).length,
    configured_domains: domains
      .filter((view) => view.configured)
      .map((view) => view.domain),
    domains,
    by_domain: byDomain,
  };
}

/** One domain's stored config (normalised) or null when unconfigured. */
export function getDomainEvalConfig(domain, opts = {}) {
  const canonical = normalizeConfigDomain(domain);
  const doc = readDomainConfigDoc(opts);
  const stored = doc.domains[canonical];
  return stored ? normalizeStoredDomainConfig(stored, canonical) : null;
}

/** Read one domain's view (unconfigured → configured=false with missing fields). */
export function getDomainEvalConfigView(domain, opts = {}) {
  const canonical = normalizeConfigDomain(domain);
  const listed = listDomainEvalConfigs(opts);
  return listed.by_domain[canonical];
}

/**
 * Create/update one domain's config (only that domain's slot changes).
 * Returns `{ config, view, path, store }`.
 */
export function setDomainEvalConfig(input = {}, opts = {}) {
  const patch = normalizeDomainConfigInput(input);
  const file = resolveDomainConfigPath(opts);
  const doc = readDomainConfigDoc({ path: file });
  const existing = doc.domains[patch.domain] ?? emptyDomainConfig(patch.domain);
  const at =
    opts.at !== undefined && opts.at !== null
      ? String(opts.at)
      : new Date().toISOString();
  const merged = mergeDomainEvalConfig(existing, { ...patch, updated_at: at });
  const nextDoc = {
    schema: DOMAIN_CONFIG_STORE_SCHEMA,
    domains: { ...doc.domains, [patch.domain]: merged },
  };
  const written = writeDomainConfigDoc(nextDoc, { path: file });
  const all = BENCH_DOMAINS.map(
    (domain) =>
      written.doc.domains[domain] ?? emptyDomainConfig(domain),
  );
  return {
    config: merged,
    view: domainConfigView(merged, { allConfigs: all }),
    path: file,
    store: written.doc,
  };
}

/**
 * Bind an upstream prompt record (prompt_create / prompt_get answer) to one
 * domain's config. Other domains are not touched.
 */
export function bindDomainPromptInStore(domain, promptRecord, opts = {}) {
  const canonical = normalizeConfigDomain(domain);
  if (!promptRecord || typeof promptRecord !== "object" || Array.isArray(promptRecord)) {
    throw new TypeError("promptRecord must be a prompt object");
  }
  const name = String(promptRecord.name ?? promptRecord.prompt_name ?? "").trim();
  if (!name) throw new RangeError("promptRecord.name must be a non-empty string");
  return setDomainEvalConfig(
    {
      domain: canonical,
      prompt: {
        name,
        content: promptRecord.content ?? null,
        contract_type: promptRecord.contract_type ?? promptRecord.contractType ?? null,
        purpose: promptRecord.purpose ?? null,
        description: promptRecord.description ?? null,
        prompt_type: promptRecord.prompt_type ?? promptRecord.promptType ?? null,
      },
    },
    opts,
  );
}

/** Clear only the prompt binding of one domain's config (after prompt_delete). */
export function clearDomainPromptBindingInStore(domain, opts = {}) {
  const canonical = normalizeConfigDomain(domain);
  const file = resolveDomainConfigPath(opts);
  const doc = readDomainConfigDoc({ path: file });
  const existing = doc.domains[canonical] ?? emptyDomainConfig(canonical);
  const at =
    opts.at !== undefined && opts.at !== null
      ? String(opts.at)
      : new Date().toISOString();
  const updated = {
    ...normalizeStoredDomainConfig(existing, canonical),
    prompt_name: null,
    prompt_content: null,
    prompt_contract_type: null,
    prompt_purpose: null,
    prompt_description: null,
    prompt_type: null,
    updated_at: at,
  };
  const nextDoc = {
    schema: DOMAIN_CONFIG_STORE_SCHEMA,
    domains: { ...doc.domains, [canonical]: updated },
  };
  const written = writeDomainConfigDoc(nextDoc, { path: file });
  const all = BENCH_DOMAINS.map(
    (d) => written.doc.domains[d] ?? emptyDomainConfig(d),
  );
  return {
    config: updated,
    view: domainConfigView(updated, { allConfigs: all }),
    path: file,
    store: written.doc,
  };
}