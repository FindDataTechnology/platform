// make-meta-fleet-a-real-field — read surface must distinguish three states:
// "record" (row flagged internal), "config" (FLEET_META_IDS fallback), null
// (normal fleet). Prior implementation returned "config" for every non-internal
// fleet, so ops could not tell which fleets actually got the reserved lane.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-meta-"));
const dbAt = (name) => createFleetDatabase({ file: path.join(ROOT, `${name}.db`) });

const ORIGINAL_META_IDS = process.env.FLEET_META_IDS;

function withMetaIds(ids, fn) {
  if (ids === undefined) delete process.env.FLEET_META_IDS;
  else process.env.FLEET_META_IDS = ids;
  try {
    return fn();
  } finally {
    if (ORIGINAL_META_IDS === undefined) delete process.env.FLEET_META_IDS;
    else process.env.FLEET_META_IDS = ORIGINAL_META_IDS;
  }
}

test("metaSource: record wins when row is flagged internal", () => {
  withMetaIds("f_meta,f_config_only", () => {
    const db = dbAt("record-wins");
    db.createFleet({ id: "f_meta", name: "Meta", ownerEmail: "o@x", internal: true });
    assert.equal(db.getFleet("f_meta").internal, true);
    assert.equal(db.getFleet("f_meta").metaSource, "record");
  });
});

test("metaSource: config fallback for non-internal fleet in FLEET_META_IDS", () => {
  withMetaIds("f_meta,f_config_only", () => {
    const db = dbAt("config-fallback");
    db.createFleet({ id: "f_config_only", name: "ConfigMeta", ownerEmail: "o@x" });
    assert.equal(db.getFleet("f_config_only").internal, false);
    assert.equal(db.getFleet("f_config_only").metaSource, "config");
  });
});

test("metaSource: null for a normal fleet not in config", () => {
  withMetaIds("f_meta,f_config_only", () => {
    const db = dbAt("normal");
    db.createFleet({ id: "f_plain", name: "Plain", ownerEmail: "o@x" });
    assert.equal(db.getFleet("f_plain").internal, false);
    assert.equal(db.getFleet("f_plain").metaSource, null);
  });
});

test("flipping internal flips the read-side source", () => {
  withMetaIds("f_flip", () => {
    const db = dbAt("flip");
    db.createFleet({ id: "f_flip", name: "Flip", ownerEmail: "o@x" });
    assert.equal(db.getFleet("f_flip").metaSource, "config");
    db.updateFleet("f_flip", { internal: true });
    assert.equal(db.getFleet("f_flip").metaSource, "record");
    db.updateFleet("f_flip", { internal: false });
    assert.equal(db.getFleet("f_flip").metaSource, "config");
  });
});

test("metaSource is null when config is absent", () => {
  withMetaIds(undefined, () => {
    const db = dbAt("no-config");
    db.createFleet({ id: "f_solo", name: "Solo", ownerEmail: "o@x" });
    assert.equal(db.getFleet("f_solo").metaSource, null);
  });
});
