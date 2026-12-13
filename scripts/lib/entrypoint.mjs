import { realpathSync } from "node:fs";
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
