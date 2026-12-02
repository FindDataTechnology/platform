// ── Public read-only publication (openspec: knowledge-publication) ──────────
//
// A public publication is an explicit, separate artifact: publishing for the
// public writes a stripped projection (JSON) into KNOWLEDGE_PUBLIC_DIR and
// touches neither the owner's page nor the team shared copy. The gateway reads
// this same directory directly, so an anonymous request never needs a cell.
// Disabled (not created) when KNOWLEDGE_PUBLIC_DIR is unset — the same
// degrade-open convention as team sharing.

import fs from "node:fs";
import path from "node:path";

export function publicDir() {
  return (process.env.KNOWLEDGE_PUBLIC_DIR || "").trim() || null;
}

export function publicationEnabled() {
  return Boolean(publicDir());
}

// Reader-facing fields only. Provenance/ACL internals (sources, generated,
// verified, audience, visibility, rel paths) MUST NOT reach an anonymous reader.
export function publicProjection(concept) {
  return {
    id: concept.id,
    type: concept.type || "",
    title: concept.title || concept.id,
    description: concept.description || "",
    status: concept.status || "stable",
    body: concept.body ?? "",
  };
}

// <public>/<id>.json, contained to the public dir. Null when disabled or the
// id escapes the root.
function projectionFile(id) {
  const root = publicDir();
  if (!root) return null;
  const rel = `${String(id).replace(/\\/g, "/").replace(/\.md$/i, "")}.json`;
  const target = path.resolve(path.join(root, rel));
  return target.startsWith(path.resolve(root) + path.sep) ? target : null;
}

function walkJson(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJson(abs, out);
    else if (ent.isFile() && ent.name.endsWith(".json")) out.push(abs);
  }
  return out;
}

function readProjection(abs) {
  try {
    const parsed = JSON.parse(fs.readFileSync(abs, "utf8"));
    return parsed && typeof parsed === "object" && typeof parsed.id === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export function listPublicProjections() {
  const root = publicDir();
  if (!root) return [];
  return walkJson(root).map(readProjection).filter(Boolean);
}

export function getPublicProjection(id) {
  const file = projectionFile(id);
  return file ? readProjection(file) : null;
}

export function writePublicProjection(projection) {
  const file = projectionFile(projection.id);
  if (!file) throw new Error("publication_disabled");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(projection, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function removePublicProjection(id) {
  const file = projectionFile(id);
  if (!file || !fs.existsSync(file)) return false;
  fs.rmSync(file);
  return true;
}
