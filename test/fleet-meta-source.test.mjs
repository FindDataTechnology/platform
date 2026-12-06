// make-meta-fleet-a-real-field — the read surface must expose where a fleet's
// meta identity comes from: "record" when the row is flagged internal, else
// "config" (the config-shipped meta fleet).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-meta-"));
const dbAt = (name) => createFleetDatabase({ file: path.join(ROOT, `${name}.db`) });

test("metaSource is 'record' for an internal fleet, 'config' otherwise", () => {
  const db = dbAt("meta");

  db.createFleet({ id: "f_meta", name: "Meta", ownerEmail: "o@x", internal: true });
  assert.equal(db.getFleet("f_meta").metaSource, "record");

  db.createFleet({ id: "f_plain", name: "Plain", ownerEmail: "o@x" });
  assert.equal(db.getFleet("f_plain").metaSource, "config");

  // Flipping the internal flag flips the source on the read surface.
  db.updateFleet("f_plain", { internal: true });
  assert.equal(db.getFleet("f_plain").metaSource, "record");
});
