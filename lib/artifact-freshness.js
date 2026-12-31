// Shared filesystem freshness probe for path-backed artifacts.
// Kept outside lib/artifact-ledger.js so the ledger core stays pure (no fs).
import fs from "node:fs";
import path from "node:path";

export function probeArtifactPath(filePath, { baseDir = null } = {}) {
  if (!filePath || typeof filePath !== "string") return null;
  const resolved = path.isAbsolute(filePath)
    ? filePath
    : baseDir
      ? path.resolve(baseDir, filePath)
      : path.resolve(filePath);
  try {
    const stat = fs.statSync(resolved);
    return { exists: stat.isFile(), mtimeMs: stat.mtimeMs };
  } catch {
    return { exists: false };
  }
}

export default { probeArtifactPath };