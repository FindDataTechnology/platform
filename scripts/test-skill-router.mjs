// harness-skill-router —— router 正文、描述预算、直连例外、自引用、撤回与 stub 门禁
// Run: node --test scripts/test-skill-router.mjs

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = mkdtempSync(path.join(tmpdir(), "skill-router-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.FACET_APPLIED_PATH = path.join(tmp, "applied.json");

const sm = await import("../skill-materialize.js");
const { validateHarnessCatalog } = await import("../lib/harness-catalog.js");

function catalogHarness(install) {
  return {
    schema: "harness-catalog/v1",
    harnesses: [{
      id: "test-harness",
      install: {
        skillsDir: "~/.test/skills",
        mcpFile: "~/.test/mcp.json",
        mcpShape: { format: "json" },
        ...install,
      },
    }],
  };
}

test("catalog accepts a valid skillRouter and rejects an unknown stub", () => {
  assert.deepEqual(validateHarnessCatalog(catalogHarness({ skillRouter: { stub: "skill-frontmatter" } })), []);
  assert.deepEqual(validateHarnessCatalog(catalogHarness({ skillRouter: null })), []);
  const errors = validateHarnessCatalog(catalogHarness({ skillRouter: { stub: "nope" } }));
  assert.ok(errors.some((e) => e.includes("skillRouter.stub")));
});

test("catalog requires a dir for a commands-dir router", () => {
  const errors = validateHarnessCatalog(catalogHarness({ skillRouter: { stub: "commands-dir" } }));
  assert.ok(errors.some((e) => e.includes("skillRouter.dir")));
});

function makeSkill(base, name, { frontmatter = null, description = `描述 ${name}` } = {}) {
  const dir = path.join(base, name);
  mkdirSync(dir, { recursive: true });
  const fm = frontmatter && typeof frontmatter === "object"
    ? `---\n${Object.entries(frontmatter).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n`
    : "";
  writeFileSync(path.join(dir, "SKILL.md"), `${fm}# ${name}\n\nbody\n`);
  return { name, description, dir, frontmatter: frontmatter && typeof frontmatter === "object" ? frontmatter : null };
}

test("router body lists every routed skill with its full description and path", () => {
  const base = path.join(tmp, "body");
  const skills = [
    makeSkill(base, "alpha"),
    makeSkill(base, "beta"),
    makeSkill(base, "gamma"),
  ];
  const root = sm.buildRouterRoot({ name: "router", skills });
  const md = readFileSync(path.join(root, "SKILL.md"), "utf8");
  for (const s of skills) {
    assert.ok(md.includes(`**${s.name}**`), `${s.name} missing from body`);
    assert.ok(md.includes(s.description), `${s.name} description missing`);
    assert.ok(md.includes(path.join(s.dir, "SKILL.md")), `${s.name} path missing`);
  }
  for (const s of skills) {
    assert.ok(readlinkSync(path.join(root, ".skills", s.name)), `${s.name} symlink missing`);
  }
  assert.equal(readdirSync(path.join(root, ".skills")).length, 3);
});

test("router description keeps whole names and states the remainder", () => {
  const skills = ["a-very-long-skill-name", "another-long-skill-name", "third-long-skill-name"]
    .map((name) => ({ name, description: name }));
  const desc = sm.routerDescription(skills, 60);
  assert.ok(desc.includes("另有 1 个，列在本技能正文"), desc);
  // No name may be cut in half: every name is either fully present or absent.
  for (const name of skills.map((s) => s.name)) {
    const full = desc.includes(name);
    const prefix = name.slice(0, -1);
    assert.ok(!(!full && desc.includes(prefix)), `half-name leak: ${prefix}`);
  }
});

test("routedSkills excludes all four direct-connection exception classes", () => {
  const base = path.join(tmp, "exceptions");
  const skills = [
    makeSkill(base, "user-invoke-off", { frontmatter: { "user-invocable": false } }),
    makeSkill(base, "model-disabled", { frontmatter: { "disable-model-invocation": true } }),
    makeSkill(base, "kept-direct"),
    makeSkill(base, "already-exists"),
    makeSkill(base, "routed-one"),
    makeSkill(base, "routed-two"),
  ];
  const routed = sm.routedSkills({
    skills,
    directOverrides: ["kept-direct"],
    targetExistingNames: ["already-exists"],
  });
  assert.deepEqual(routed.map((s) => s.name).sort(), ["routed-one", "routed-two"]);
});

test("router refuses a directory inside one of its routed skill dirs", () => {
  const base = path.join(tmp, "selfref");
  const skill = makeSkill(base, "big-skill");
  assert.throws(
    () => sm.buildRouterRoot({ name: "self-router", skills: [skill], root: path.join(skill.dir, "router") }),
    /inside routed skill dir/,
  );
});

test("writing the router twice is idempotent", () => {
  const base = path.join(tmp, "idempotent");
  const skills = [makeSkill(base, "one"), makeSkill(base, "two")];
  const root = sm.buildRouterRoot({ name: "router", skills });
  const before = readFileSync(path.join(root, "SKILL.md"), "utf8");
  const linksBefore = Object.fromEntries(skills.map((s) => [s.name, readlinkSync(path.join(root, ".skills", s.name))]));
  sm.buildRouterRoot({ name: "router", skills });
  assert.equal(readFileSync(path.join(root, "SKILL.md"), "utf8"), before);
  for (const s of skills) {
    assert.equal(readlinkSync(path.join(root, ".skills", s.name)), linksBefore[s.name]);
  }
});

test("retract removes only router-written bytes and reports a hand-edited stub", () => {
  const base = path.join(tmp, "retract");
  const skill = makeSkill(base, "routed");
  const root = sm.buildRouterRoot({ name: "router", skills: [skill], harness: "dsh" });
  sm.writeRoutingStubs({
    root,
    skills: [skill],
    readers: ["dsh"],
    understands: () => true,
  });
  const stub = path.join(root + ".stubs", "routed", "SKILL.md");
  assert.ok(readFileSync(stub, "utf8").includes("disable-model-invocation: true"));

  // A clean router is fully removable.
  assert.deepEqual(sm.retractRouterWrites("dsh"), { removed: 2, modified: 0, missing: 0 });
  assert.throws(() => readFileSync(path.join(root, "SKILL.md")), /ENOENT/);
});

test("a hand-edited stub reports MODIFIED instead of being silently deleted", () => {
  const base = path.join(tmp, "retract-modified");
  const skill = makeSkill(base, "routed");
  const root = sm.buildRouterRoot({ name: "router", skills: [skill], harness: "dsh" });
  sm.writeRoutingStubs({
    root,
    skills: [skill],
    readers: ["dsh"],
    understands: () => true,
  });
  const stub = path.join(root + ".stubs", "routed", "SKILL.md");
  writeFileSync(stub, '<!-- facet:skill-router:stub:routed:begin -->\nhand edited\n<!-- facet:skill-router:stub:routed:end -->\n');
  const out = sm.retractRouterWrites("dsh");
  assert.equal(out.modified, 1);
  assert.equal(out.removed, 1);
  assert.equal(readFileSync(stub, "utf8"), '<!-- facet:skill-router:stub:routed:begin -->\nhand edited\n<!-- facet:skill-router:stub:routed:end -->\n');
});

test("a directory whose readers do not all understand the flag gets no stubs", () => {
  const base = path.join(tmp, "flag-gate");
  const skill = makeSkill(base, "routed");
  const root = sm.buildRouterRoot({ name: "router", skills: [skill] });
  const out = sm.writeRoutingStubs({
    root,
    skills: [skill],
    readers: ["claude-code"],
    understands: () => false,
  });
  assert.equal(out.written, 0);
  assert.match(out.reason, /disable-model-invocation/);
  // The direct symlink the router built is untouched.
  assert.ok(readlinkSync(path.join(root, ".skills", "routed")));
});
test("facet CLI writes command stubs for a supported target and nothing for an unsupported one", async () => {
  const cli = await import("../facet/cli/facet.js");
  const base = path.join(tmp, "cli");
  const skillDir = path.join(base, "skills");
  mkdirSync(path.join(skillDir, "alpha"), { recursive: true });
  writeFileSync(path.join(skillDir, "alpha", "SKILL.md"), "---\nname: alpha\ndescription: d\n---\nbody\n");
  process.env.FACET_HOME = base;
  await cli.writeSkillRouterState({ enabled: true, direct: [] });

  const out = await cli.installRouterStubs("claude-code", {
    dir: skillDir,
    skills: [{ name: "alpha", description: "d" }],
  });
  assert.equal(out.written, 1);
  const command = path.join(base, ".claude", "commands", "alpha.md");
  assert.ok(readFileSync(command, "utf8").includes("/alpha"));

  const unsupported = path.join(base, "unsupported");
  mkdirSync(unsupported, { recursive: true });
  const before = readdirSync(unsupported);
  const out2 = await cli.installRouterStubs("trae", { dir: unsupported, skills: [{ name: "alpha", description: "d" }] });
  assert.equal(out2.written, 0);
  assert.match(out2.reason, /unsupported/);
  assert.deepEqual(readdirSync(unsupported), before);
  delete process.env.FACET_HOME;
});
