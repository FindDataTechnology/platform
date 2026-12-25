// lib/capability-profiles.js — capability-profile/1 host glue: read + validate
// profile files (YAML/JSON) and list the profiles directory.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  defaultProfilesDir,
  loadCapabilityProfileFile,
  loadCapabilityProfilesDir,
  parseCapabilityProfileText,
} from "./capability-profiles.js";

const GOOD_YAML = `schema: capability-profile/1
id: demo-team
name: 示例团队
roles:
  - id: proposer
    goals:
      - 来了一个新需求
    required:
      - demo-pack:alpha
    permissions: []
    budget:
      maxTokens: 2000
`;

test("parseCapabilityProfileText accepts YAML and JSON; invalid documents throw INVALID_PROFILE with errors", () => {
  const parsed = parseCapabilityProfileText(GOOD_YAML);
  assert.equal(parsed.id, "demo-team");
  const json = parseCapabilityProfileText(JSON.stringify({ schema: "capability-profile/1", id: "j", roles: [{ id: "r", goals: ["g"] }] }));
  assert.equal(json.id, "j");
  assert.throws(
    () => parseCapabilityProfileText("schema: capability-profile/1\nid: x\nroles:\n  - id: r\n    goals: []\n    skills: [a]\n", { file: "x.yaml" }),
    (err) => err.code === "INVALID_PROFILE" && err.details.errors.some((e) => e.includes("skills")),
  );
  assert.throws(() => parseCapabilityProfileText("::: not yaml : [", { file: "bad.yaml" }), (err) => err.code === "INVALID_PROFILE");
});

test("loadCapabilityProfileFile reads a file and reports missing files as PROFILE_NOT_FOUND", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-profile-"));
  const file = path.join(dir, "team.yaml");
  fs.writeFileSync(file, GOOD_YAML);
  const loaded = loadCapabilityProfileFile(file);
  assert.equal(loaded.profile.id, "demo-team");
  assert.equal(loaded.file, path.resolve(file));
  assert.throws(() => loadCapabilityProfileFile(path.join(dir, "nope.yaml")), (err) => err.code === "PROFILE_NOT_FOUND");
  assert.throws(() => loadCapabilityProfileFile(""), (err) => err.code === "INVALID_PROFILE");
});

test("loadCapabilityProfilesDir lists yaml/json profiles, reports invalid ones in skipped, throws on missing dir", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-profiles-dir-"));
  fs.writeFileSync(path.join(dir, "a.yaml"), GOOD_YAML);
  fs.writeFileSync(path.join(dir, "b.json"), JSON.stringify({ schema: "capability-profile/1", id: "b-team", roles: [{ id: "r", goals: ["g"] }] }));
  fs.writeFileSync(path.join(dir, "broken.yaml"), "schema: capability-profile/1\nid: broken\nroles:\n  - id: r\n    goals: []\n");
  fs.writeFileSync(path.join(dir, "README.md"), "ignored");
  const out = loadCapabilityProfilesDir(dir);
  assert.equal(out.dir, path.resolve(dir));
  assert.deepEqual(out.profiles.map((p) => p.profile.id), ["demo-team", "b-team"]);
  assert.equal(out.skipped.length, 1);
  assert.equal(out.skipped[0].file, "broken.yaml");
  assert.throws(() => loadCapabilityProfilesDir(path.join(dir, "nope")), (err) => err.code === "PROFILE_NOT_FOUND");
});

test("defaultProfilesDir: deps.profilesDir > FACET_PROFILES_DIR > repo capability-profiles/", () => {
  assert.equal(defaultProfilesDir({ profilesDir: "/tmp/some-profiles" }), path.resolve("/tmp/some-profiles"));
  assert.equal(defaultProfilesDir({ env: { FACET_PROFILES_DIR: "/tmp/env-profiles" } }), path.resolve("/tmp/env-profiles"));
  const repoDir = defaultProfilesDir({ env: {} });
  assert.ok(repoDir, "repo capability-profiles/ should be found when no override is set");
  assert.ok(fs.existsSync(path.join(repoDir, "facet-steward.yaml")), `${repoDir} should hold the example profile`);
});

test("repo capability-profiles/facet-steward.yaml is valid", () => {
  const loaded = loadCapabilityProfileFile(path.resolve("capability-profiles/facet-steward.yaml"));
  assert.equal(loaded.profile.id, "facet-steward");
  assert.deepEqual(loaded.profile.roles.map((r) => r.id), ["proposer", "verifier"]);
});