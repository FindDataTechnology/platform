import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// argv[1] is the path as invoked (possibly through a symlink, e.g. macOS
// /tmp -> /private/tmp); import.meta.url already points at the real file.
// Compare realpaths on both sides, or a symlinked entry silently exits 0
// without running main ("没跑就绿").
export function isEntrypoint(importMetaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(importMetaUrl));
  } catch {
    return false; // argv[1] is not an existing path: we are being imported
  }
}

// Bundle-safe direct-entry check: inside an esbuild bundle every module's
// import.meta.url collapses to the bundle path (facet/cli/dist/facet.js), so
// isEntrypoint() turns true for every dynamically imported CLI module and the
// module's main() runs with the bundle's argv (e.g. `facet tide flow list`
// executing flowMain(["tide","flow","list"]) → "未知子命令: tide").
// Requiring argv[1]'s basename to equal the script's own filename keeps direct
// `node scripts/<name>.mjs …` working while staying false in the bundle.
export function isScriptEntry(scriptName, importMetaUrl, argv1 = process.argv[1]) {
  if (!argv1 || path.basename(argv1) !== scriptName) return false;
  return isEntrypoint(importMetaUrl, argv1);
}
