// facet-capability-skills: first-party guides install into a harness + uninstall
// retracts exactly them. Run: node --test facet/cli/capability-guides.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installFirstPartyGuides, FIRST_PARTY_GUIDES } from "./facet.js";

function sandbox() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-guides-"));
  // applied-ledger keys off HOME; FACET_HOME for the rest.
  return { home };
}

async function withHome(home, fn) {
  const prev = { HOME: process.env.HOME, FACET_HOME: process.env.FACET_HOME, FACET_APPLIED_PATH: process.env.FACET_APPLIED_PATH };
  process.env.HOME = home;
  process.env.FACET_HOME = home;
  delete process.env.FACET_APPLIED_PATH;
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test("first-party guides install their SKILL.md into the harness skills dir", async () => {
  const { home } = sandbox();
  try {
    const out = await withHome(home, () => installFirstPartyGuides({ harness: "claude-code" }));
    assert.ok(out.root, "a packs root was found");
    const facetSkill = path.join(home, ".claude", "skills", "use-facet", "SKILL.md");
    const tideSkill = path.join(home, ".claude", "skills", "use-tide", "SKILL.md");
    assert.ok(fs.existsSync(facetSkill), "use-facet SKILL.md landed");
    assert.ok(fs.existsSync(tideSkill), "use-tide SKILL.md landed");
    assert.match(fs.readFileSync(facetSkill, "utf8"), /facet/, "content is the real guide");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("install records each skill in the applied ledger under its packId", async () => {
  const { home } = sandbox();
  try {
    await withHome(home, async () => {
      await installFirstPartyGuides({ harness: "claude-code" });
      const led = await import("../../lib/applied-ledger.js");
      const facet = led.list({ harness: "claude-code", packId: "facet-guide" });
      const tide = led.list({ harness: "claude-code", packId: "tide-guide" });
      assert.equal(facet.length, 1, "facet-guide recorded one skills entry");
      assert.equal(facet[0].kind, "skills");
      assert.equal(tide.length, 1, "tide-guide recorded one skills entry");
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("uninstall(revert) retracts only the named pack's skills, leaves the other", async () => {
  const { home } = sandbox();
  try {
    await withHome(home, async () => {
      await installFirstPartyGuides({ harness: "claude-code" });
      const led = await import("../../lib/applied-ledger.js");
      const rec = led.list({ harness: "claude-code", packId: "facet-guide" })[0];
      led.retract(rec);
      assert.equal(fs.existsSync(path.join(home, ".claude", "skills", "use-facet")), false, "facet-guide skill gone");
      assert.equal(fs.existsSync(path.join(home, ".claude", "skills", "use-tide")), true, "tide-guide skill untouched");
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("FIRST_PARTY_GUIDES names the shipped guides and each has a manifest", async () => {
  assert.deepEqual([...FIRST_PARTY_GUIDES].sort(), ["facet-guide", "tide-guide"]);
  const { home } = sandbox();
  try {
    const out = await withHome(home, () => installFirstPartyGuides({ harness: "claude-code" }));
    for (const r of out.results) assert.notEqual(r.status, "absent", `${r.packId} should be present in the repo packs/`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
