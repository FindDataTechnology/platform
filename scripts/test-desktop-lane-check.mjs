// Three-way lane reconciliation (harden-desktop-release-lane 4.2): the check
// must fail when ANY side drifts, and must fail on a pre-release marker even
// when all three sides agree (the 1.3.29-test case: all wrong the same way).

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SCRIPT = new URL("./desktop-lane-check.sh", import.meta.url).pathname;

// The subject is internal distribution plumbing and is deliberately absent from
// the public OSS snapshot (EXCLUDE_PATHS). Skipping there keeps the public unit
// lane green without pretending the check ran; in the private repo the file is
// always present and every case below executes for real.
const MISSING = !existsSync(SCRIPT);
const skip = MISSING ? "internal: desktop-lane-check.sh is not in the public snapshot" : false;

function run({ publicVer, channelVer, relayVer, omit, publicSiblings = {} }) {
  const dir = mkdtempSync(path.join(tmpdir(), "lane-check-"));
  const yml = (v) => `version: ${v}\nfiles:\n  - url: a.exe\n    sha512: AAAA\n    size: 1\n`;
  const write = (name, body) => {
    const f = path.join(dir, name);
    writeFileSync(f, body);
    return `file://${f}`;
  };
  const env = {
    ...process.env,
    DESKTOP_LANE_LOG: path.join(dir, "check.log"),
    DESKTOP_LANE_PUBLIC: write("public.yml", yml(publicVer)),
    DESKTOP_LANE_CHANNEL: write("channel.json", JSON.stringify({ version: channelVer })),
    DESKTOP_LANE_TAILNET: write("tailnet.yml", yml(relayVer)),
  };
  // Sibling metadata beside the public lane: the check probes them from the
  // same directory, so the fake "host" is a directory the script can read.
  const laneDir = path.join(dir, "public-lane");
  mkdirSync(laneDir, { recursive: true });
  writeFileSync(path.join(laneDir, "latest.yml"), yml(publicVer));
  for (const [name, ver] of Object.entries(publicSiblings)) writeFileSync(path.join(laneDir, name), yml(ver));
  env.DESKTOP_LANE_PUBLIC = `file://${path.join(laneDir, "latest.yml")}`;
  if (omit) delete env[omit];
  const res = spawnSync("bash", [SCRIPT], { env, encoding: "utf8" });
  return { code: res.status, log: readFileSync(path.join(dir, "check.log"), "utf8") };
}

test("three sides agree → OK (exit 0)", { skip }, () => {
  const r = run({ publicVer: "1.3.28", channelVer: "1.3.28", relayVer: "1.3.28" });
  assert.equal(r.code, 0, r.log);
  assert.match(r.log, /LANE-CHECK OK public=1\.3\.28 channel=1\.3\.28 tailnet=1\.3\.28/);
});

test("tailnet fallback ahead of public → OK, flagged for promotion", { skip }, () => {
  const r = run({ publicVer: "1.3.27", channelVer: "1.3.27", relayVer: "1.3.28" });
  assert.equal(r.code, 0, r.log);
  assert.match(r.log, /fallback ahead/);
});

test("tailnet fallback BEHIND public → FAIL (fallback clients would be stranded)", { skip }, () => {
  const r = run({ publicVer: "1.3.28", channelVer: "1.3.28", relayVer: "1.3.27" });
  assert.equal(r.code, 1);
  assert.match(r.log, /BEHIND/);
});

test("channel.json behind the lane → FAIL", { skip }, () => {
  const r = run({ publicVer: "1.3.28", channelVer: "1.3.27", relayVer: "1.3.28" });
  assert.equal(r.code, 1);
  assert.match(r.log, /public=1\.3\.28 channel=1\.3\.27/);
});



test("a pre-release on all three sides is still a FAIL (the 1.3.29-test shape)", { skip }, () => {
  const r = run({ publicVer: "1.3.29-test", channelVer: "1.3.29-test", relayVer: "1.3.29-test" });
  assert.equal(r.code, 1);
  assert.match(r.log, /pre-release version/);
});

test("unreadable public lane → FAIL", { skip }, () => {
  const r = run({ publicVer: "", channelVer: "1.3.28", relayVer: "1.3.28" });
  assert.equal(r.code, 1);
  assert.match(r.log, /public lane unreadable/);
});

test("a lane whose platform metadata disagree on version → FAIL", { skip }, () => {
  // public lane serves latest.yml=1.3.28 beside latest-linux.yml=1.3.27
  const r = run({ publicVer: "1.3.28", channelVer: "1.3.28", relayVer: "1.3.28", publicSiblings: { "latest-linux.yml": "1.3.27" } });
  assert.equal(r.code, 1);
  assert.match(r.log, /public lane metadata disagrees: latest-linux\.yml=1\.3\.27/);
});

test("matching platform metadata passes", { skip }, () => {
  const r = run({ publicVer: "1.3.28", channelVer: "1.3.28", relayVer: "1.3.28", publicSiblings: { "latest-linux.yml": "1.3.28", "latest-mac.yml": "1.3.28" } });
  assert.equal(r.code, 0, r.log);
});
