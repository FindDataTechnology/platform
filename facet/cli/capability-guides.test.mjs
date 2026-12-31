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

// 2026-12-31：facet-expose 加入指南集（5→6）。与 tide-guide 同理，集合从 pack manifest
// 推导而非钉字面量——断言语义不变：ledger 条目数 == manifest 声明的技能数。
const FACET_SKILLS = (() => {
  const packsDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..", "packs");
  const m = JSON.parse(fs.readFileSync(path.join(packsDir, "facet-guide", "manifest.json"), "utf8"));
  return m.skills.map((s) => s.name);
})();
// 2026-12-14: tide-harness-usage joined the guide set (7).
// 2026-12-15：集合从 pack manifest 推导而非钉字面量——skill-suite 扩集（7→10）时
// 钉死列表假红。断言语义不变：ledger 条目数 == manifest 声明的技能数。
const TIDE_SKILLS = (() => {
  const packsDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..", "packs");
  const m = JSON.parse(fs.readFileSync(path.join(packsDir, "tide-guide", "manifest.json"), "utf8"));
  return m.skills.map((s) => s.name);
})();

test("first-party guides install every declared verb SKILL.md into the harness skills dir", async () => {
  const { home } = sandbox();
  try {
    const out = await withHome(home, () => installFirstPartyGuides({ harness: "claude-code" }));
    assert.ok(out.root, "a packs root was found");
    for (const name of [...FACET_SKILLS, ...TIDE_SKILLS]) {
      const file = path.join(home, ".claude", "skills", name, "SKILL.md");
      assert.ok(fs.existsSync(file), `${name} SKILL.md landed`);
      assert.match(fs.readFileSync(file, "utf8"), /^---\nname: /, `${name} carries skill frontmatter`);
    }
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
      assert.equal(facet.length, FACET_SKILLS.length, "facet-guide recorded one entry per skill");
      assert.ok(facet.every((r) => r.kind === "skills"));
      assert.equal(tide.length, TIDE_SKILLS.length, "tide-guide recorded one entry per skill");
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
      for (const rec of led.list({ harness: "claude-code", packId: "facet-guide" })) led.retract(rec);
      for (const name of FACET_SKILLS) assert.equal(fs.existsSync(path.join(home, ".claude", "skills", name)), false, `${name} gone`);
      for (const name of TIDE_SKILLS) assert.equal(fs.existsSync(path.join(home, ".claude", "skills", name)), true, `${name} untouched`);
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("FIRST_PARTY_GUIDES names the shipped guides and each has a manifest with declared skills", async () => {
  assert.deepEqual([...FIRST_PARTY_GUIDES].sort(), ["facet-guide", "tide-guide"]);
  const { home } = sandbox();
  try {
    const out = await withHome(home, () => installFirstPartyGuides({ harness: "claude-code" }));
    for (const r of out.results) {
      assert.notEqual(r.status, "absent", `${r.packId} should be present in the repo packs/`);
      assert.ok(r.written.length > 0 && r.written.every((w) => w.status === "written"), `${r.packId} wrote all skills`);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
