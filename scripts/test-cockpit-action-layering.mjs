// Guards the cockpit action layering (openspec: team-cockpit-information-
// architecture). Post-level actions live in the inspector drawer; the header
// may only carry team-level actions. The rule is enforced here rather than in
// prose because the old append-stack layout is exactly what happens when
// nobody checks.
//
// Red/green: add `await memberAction(...)` inside the cockpit header → this
// script exits 1; remove it → exits 0.
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../web/src/pages/FleetsPage.tsx", import.meta.url), "utf8");
const start = src.indexOf('data-testid="cockpit-header"');
const end = start < 0 ? -1 : src.indexOf("</header>", start);
if (start < 0 || end < 0) {
  console.error("cockpit header not found — the layout changed; update this check");
  process.exit(1);
}
const header = src.slice(start, end);
const offenders = header.match(/memberAction\s*\(/g) ?? [];
if (offenders.length > 0) {
  console.error(`post-level memberAction( found ${offenders.length}× inside the cockpit header`);
  process.exit(1);
}
console.log("cockpit action layering OK (no memberAction inside the header)");
