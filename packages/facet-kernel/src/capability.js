// ── Capability routing (substrate-kernel-package) ──────────────────────────
//
// The kernel-side pack format: how a pack name becomes an id, a skill name
// becomes a directory, and what a manifest must carry to be bindable. Hosts
// own where a pack installs (editor skill dir, dsh home, ACP workspace); this
// module owns only the format so two consumers cannot drift.

/** Lowercase, collapse non-alphanumerics, trim hyphens. */
export function slugFromName(name) {
  return String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** A skill name as a directory name (dots preserved). */
export function skillDirectoryName(name) {
  return String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The id for a manifest name, or `fallback` when the name slugs to empty (e.g. CJK-only). */
export function packIdFromName(name, fallback = "draft-pack") {
  return slugFromName(name) || fallback;
}

/** Explicit id wins; otherwise derive from the name. */
export function resolvePackId(name, explicit) {
  return slugFromName(explicit) || packIdFromName(name);
}

/**
 * Validate the minimal bindable shape of a pack manifest: a name, a derived id,
 * and a skill list (string or {name}). Returns the normalized facts; throws on
 * a manifest that cannot be bound.
 */
export function validatePackManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new TypeError("pack manifest must be an object");
  }
  const name = String(manifest.name ?? "").trim();
  if (!name) throw new TypeError("pack manifest is missing 'name'");
  const skills = Array.isArray(manifest.skills) ? manifest.skills : [];
  const skillNames = skills
    .map((s) => (typeof s === "string" ? s : s?.name))
    .filter((s) => typeof s === "string" && s.trim())
    .map((s) => s.trim());
  return { name, id: resolvePackId(name, manifest.id), skills: skillNames };
}
