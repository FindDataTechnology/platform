// Declaration coherence gate: a pack's skills must not name a tool the pack
// does not grant. Proven in BOTH directions on the two real trading packs, so
// the gate cannot be permanent-green:
//   ① the shipped manifests pass;
//   ② removing one granted tool from a copy makes it fail, naming the skill+tool.
// Run: node --test scripts/test-pack-tool-declaration-coherence.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  skillDeclarationErrors,
  namedMcpTools,
} from "../lib/publish-tool-gate.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PACKS = [
  path.join(ROOT, "..", "docs", "wire-presets", "pack-manifests", "wire-paper-trading.json"),
  path.join(ROOT, "..", "docs", "wire-presets", "pack-manifests", "wire-strategy-lab.json"),
];

const load = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const clone = (o) => JSON.parse(JSON.stringify(o));

test("shipped trading packs are coherent", () => {
  for (const p of PACKS) {
    const { errors } = skillDeclarationErrors(load(p));
    assert.deepEqual(errors, [], `${path.basename(p)} should have no incoherence`);
  }
});

test("removing one granted tool makes the gate fail and names it", () => {
  for (const p of PACKS) {
    const m = load(p);
    // Find a tool some skill actually names, on a server this pack grants.
    const named = namedMcpTools(m);
    let victim = null;
    for (const [server, tools] of named) {
      const ref = m.mcpServers.find((r) => r.registryName === server);
      if (!ref || !Array.isArray(ref.allowTools)) continue;
      for (const tool of tools.keys()) {
        if (ref.allowTools.includes(tool)) { victim = { server, tool, ref }; break; }
      }
      if (victim) break;
    }
    assert.ok(victim, `${path.basename(p)}: no grant to remove for the reverse test`);

    const broken = clone(m);
    const ref = broken.mcpServers.find((r) => r.registryName === victim.server);
    ref.allowTools = ref.allowTools.filter((t) => t !== victim.tool);

    const { errors } = skillDeclarationErrors(broken);
    assert.ok(errors.length > 0, "removing a granted, skill-named tool must fail");
    assert.ok(
      errors.some((e) => e.entry.includes(`${victim.server}__${victim.tool}`)),
      `the error must name ${victim.server}__${victim.tool}, got ${JSON.stringify(errors)}`
    );
  }
});

test("the slash-run shorthand is parsed, not just the explicit name", () => {
  // This is the exact shape that hid `stop_strategy`: explicit first name, then a run.
  const m = {
    name: "t",
    mcpServers: [{ registryName: "srv", allowTools: ["list_strategy_templates"] }],
    skills: [{
      name: "k",
      content: "  mcp__srv__list_strategy_templates / create_strategy / stop_strategy（做点什么）;\n",
    }],
  };
  const { errors } = skillDeclarationErrors(m);
  const named = [...namedMcpTools(m).get("srv").keys()].sort();
  assert.deepEqual(named, ["create_strategy", "list_strategy_templates", "stop_strategy"]);
  assert.equal(errors.length, 2, "both un-granted names in the run must be reported");
});

test("a fenced example does not absorb a run into a grant check", () => {
  const m = {
    name: "t",
    mcpServers: [{ registryName: "srv", allowTools: ["a_tool"] }],
    skills: [{
      name: "k",
      content: "```\nmcp__srv__a_tool / not_a_real_tool\n```\n",
    }],
  };
  const { errors } = skillDeclarationErrors(m);
  // The explicit name is still counted (it is instructive), the run is not.
  assert.deepEqual(errors, [], "a fenced example's run must not fail the publish");
});

test("naming a server the pack does not carry fails", () => {
  const m = {
    name: "t",
    mcpServers: [{ registryName: "srv", allowTools: ["a"] }],
    skills: [{ name: "k", content: "call mcp__ghost__b\n" }],
  };
  const { errors } = skillDeclarationErrors(m);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "skill_names_absent_server");
});
