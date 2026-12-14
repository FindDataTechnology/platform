// fix-inbox-count-and-time-consistency — the sidebar badge and the inbox page
// must read the SAME lane set, so the "same number" promise cannot silently
// break again. INBOX_LANES (frontend) is the single source; the server's
// LANE_IDS is frozen and must stay identical. This fails the moment one side
// gains or loses a lane without the other.
//
// Defensive check rather than import: inbox.ts pulls extensionless TS submodules
// node can't resolve, so we read its exported array literal out of the source.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { LANE_IDS } from "../server/owner-inbox.js";

function lanesFromSource(file) {
  const src = fs.readFileSync(new URL(file, import.meta.url), "utf8");
  const m = src.match(/INBOX_LANES[^=]*=\s*\[([\s\S]*?)\]/);
  assert.ok(m, `INBOX_LANES literal not found in ${file}`);
  return [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);
}

test("INBOX_LANES mirrors server LANE_IDS (same ids, same order)", () => {
  assert.deepEqual(lanesFromSource("../packages/core/src/inbox.ts"), [...LANE_IDS]);
});
