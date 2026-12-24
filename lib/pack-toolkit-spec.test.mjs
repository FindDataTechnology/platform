// Multiple named toolkits per pack. Run: node --test lib/pack-toolkit-spec.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  TOOLKIT_LIMITS,
  normalizeToolkits,
  toolkitMcpTools,
  validateToolkitsSection,
} from "./pack-toolkit-spec.js";
import { effectiveMcpTools, validatePackManifest } from "./pack-manifest.js";

const manifest = () => ({
  name: "tk-pack",
  description: "d",
  mcpServers: [
    { registryName: "fd-memory", allowTools: ["memory_query", "memory_write", "memory_read_page"] },
    { registryName: "fd-info", allowTools: ["search", "fetch"] },
    { registryName: "full-srv" },
  ],
  skills: [{ name: "s1", description: "x", content: "body" }],
  agents: [
    {
      id: "a1",
      name: "A1",
      persona: "p",
      resources: { toolkits: ["ops"], mcpTools: { "fd-memory": ["memory_query", "memory_write"] } },
    },
  ],
  toolkits: [
    {
      id: "ops",
      title: "运维工具包",
      description: "查询与检索",
      mcpServers: [
        { registryName: "fd-memory", allowTools: ["memory_query", "memory_write"] },
        "fd-info",
      ],
    },
    {
      id: "full",
      title: "全量工具包",
      mcpServers: [{ registryName: "full-srv" }],
    },
  ],
});

test("legal multiple toolkits validate and normalize", () => {
  assert.deepEqual(validatePackManifest(manifest()), []);
  assert.deepEqual(validateToolkitsSection(manifest().toolkits, { manifest: manifest() }), []);
  const tks = normalizeToolkits(manifest());
  assert.deepEqual(tks.map((t) => t.id), ["ops", "full"]);
  assert.equal(tks[0].title, "运维工具包");
  assert.deepEqual(tks[0].mcpServers[1], { registryName: "fd-info", allowTools: null });
});

test("absent toolkits keep old behavior; invalid shapes are refused", () => {
  const old = manifest();
  delete old.toolkits;
  delete old.agents[0].resources.toolkits;
  assert.deepEqual(validatePackManifest(old), []);
  const errs = (patch) => validatePackManifest({ ...manifest(), ...patch });
  assert.ok(errs({ toolkits: "ops" }).some((e) => e.entry === "toolkits"));
  assert.ok(errs({ toolkits: [] }).some((e) => /at least one/.test(e.error)));
  assert.ok(
    errs({ toolkits: Array.from({ length: TOOLKIT_LIMITS.maxToolkitsPerPack + 1 }, (_, i) => ({ id: `t${i}`, mcpServers: ["fd-info"] })) })
      .some((e) => /at most/.test(e.error)),
  );
  assert.ok(errs({ toolkits: [{ id: "Bad Id", mcpServers: ["fd-info"] }] }).some((e) => e.entry === "toolkits[0].id"));
  assert.ok(errs({ toolkits: [{ id: "x", url: "https://x", mcpServers: ["fd-info"] }] }).some((e) => e.entry?.includes("url")));
});

test("toolkit server references must exist in pack mcpServers and allowTools only narrow", () => {
  const unknownServer = manifest();
  unknownServer.toolkits[0].mcpServers = ["not-declared"];
  assert.ok(validatePackManifest(unknownServer).some((e) => /does not declare in mcpServers/.test(e.error)));

  const widen = manifest();
  widen.toolkits[0].mcpServers[0].allowTools = ["memory_query", "not-in-pack"];
  assert.ok(validatePackManifest(widen).some((e) => /outside the pack reference's allowTools/.test(e.error)));

  const dupTk = manifest();
  dupTk.toolkits[1].id = "ops";
  assert.ok(validatePackManifest(dupTk).some((e) => e.code === "toolkit_id_duplicate"));
});

test("role resources.toolkits must reference declared toolkits", () => {
  const bad = manifest();
  bad.agents[0].resources.toolkits = ["missing"];
  assert.ok(validatePackManifest(bad).some((e) => /which the pack itself does not declare/.test(e.error)));
  const dup = manifest();
  dup.agents[0].resources.toolkits = ["ops", "ops"];
  assert.ok(validatePackManifest(dup).some((e) => /twice in resources\.toolkits/.test(e.error)));
});

test("toolkitMcpTools narrows, intersects with pack allowTools and lets full-surface servers pass", () => {
  const m = manifest();
  const ops = toolkitMcpTools(m, "ops");
  assert.deepEqual(ops.get("fd-memory"), ["memory_query", "memory_write"]);
  assert.deepEqual(ops.get("fd-info"), ["search", "fetch"]);
  const full = toolkitMcpTools(m, "full");
  assert.equal(full.get("full-srv"), null);
});

test("effectiveMcpTools: toolkit binding narrows role face; absent toolkit keeps legacy", () => {
  const m = manifest();
  // ops toolkit gives fd-memory ∩ role mcpTools = memory_query/memory_write;
  // fd-info keeps its pack allowlist; full-srv is dropped because the toolkit doesn't select it.
  assert.deepEqual(effectiveMcpTools(m, m.agents[0]), {
    "fd-memory": ["memory_query", "memory_write"],
    "fd-info": ["search", "fetch"],
  });
  const legacyAgent = { id: "legacy", resources: { mcpTools: { "fd-memory": ["memory_query"] } } };
  // No resources.toolkits ⇒ full pack behavior: fd-memory narrowed + other full-surface servers omitted as before.
  assert.deepEqual(effectiveMcpTools(m, legacyAgent), {
    "fd-memory": ["memory_query"],
    "fd-info": ["search", "fetch"],
  });
  // Role binds both toolkits: union of selections.
  const both = { id: "both", resources: { toolkits: ["ops", "full"] } };
  // full-srv has no allowTools, so both the toolkit and effective face treat
  // it as full-surface (omitted from effectiveMcpTools, like legacy behavior).
  assert.deepEqual(effectiveMcpTools(m, both), {
    "fd-memory": ["memory_query", "memory_write"],
    "fd-info": ["search", "fetch"],
  });
});
