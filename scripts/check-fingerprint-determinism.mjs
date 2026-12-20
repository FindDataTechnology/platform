// Image smoke gate (harden-agent-runtime-spine 3.4): the runtime fingerprint
// must be identical across two materializations of the same configuration AND
// must move when a behaviour-bearing part moves. Runs inside the shipped image.
//
// The unit suite (scripts/test-runtime-fingerprint.mjs) pins the same two
// directions; this file is the image-level exit-code gate the publish workflow
// calls after booting the container.

import { computeRuntimeFingerprint } from "../lib/runtime-fingerprint.js";

const base = () => ({
  persona: "You are a careful analyst.\n\nReport findings.",
  skills: [
    { name: "alpha", body: "# Alpha\n\nDo alpha things.\n" },
    { name: "beta", body: "# Beta\n\nDo beta things.\n" },
  ],
  mcpServers: [
    { name: "fd-open-data", url: "https://mcp.example.com/open-data" },
    { name: "playwright", url: "http://127.0.0.1:8931" },
  ],
  toolAllowlist: { "fd-open-data": ["read", "query"], playwright: ["navigate"] },
  model: "deepseek-v4-pro",
  provider: "volces",
  effort: "high",
  matrixVersion: "dsh-0.2.1-rc.3",
});

const failures = [];
function check(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    failures.push(`${name}: ${err?.message || err}`);
    console.log(`not ok - ${name}: ${err?.message || err}`);
  }
}

check("determinism: two materializations of the same config share one bundle", () => {
  const a = computeRuntimeFingerprint(base());
  const b = computeRuntimeFingerprint(base());
  if (a.bundle !== b.bundle) throw new Error(`${a.bundle} != ${b.bundle}`);
});

check("stability: key order, line endings and array order do not move the digest", () => {
  const a = computeRuntimeFingerprint(base());
  const shuffled = base();
  shuffled.skills = [...shuffled.skills].reverse().map((s) => ({ ...s, body: s.body.replace(/\n/g, "   \r\n") }));
  shuffled.mcpServers = [...shuffled.mcpServers].reverse();
  shuffled.toolAllowlist = { playwright: ["navigate"], "fd-open-data": ["read", "query"] };
  const b = computeRuntimeFingerprint(shuffled);
  if (a.bundle !== b.bundle) throw new Error("formatting/order moved the digest");
});

check("sensitivity: one skill body change moves the bundle", () => {
  const a = computeRuntimeFingerprint(base());
  const changed = base();
  changed.skills = changed.skills.map((s) => (s.name === "alpha" ? { ...s, body: `${s.body}One more instruction.\n` } : s));
  const b = computeRuntimeFingerprint(changed);
  if (a.bundle === b.bundle) throw new Error("skill body change did not move the digest");
});

check("sensitivity: model change moves the bundle", () => {
  const a = computeRuntimeFingerprint(base());
  const changed = { ...base(), model: "deepseek-v4-flash" };
  const b = computeRuntimeFingerprint(changed);
  if (a.bundle === b.bundle) throw new Error("model change did not move the digest");
});

if (failures.length > 0) {
  console.error(`fingerprint determinism failed (${failures.length}):`);
  for (const f of failures) console.error(` - ${f}`);
  process.exit(1);
}
console.log("fingerprint determinism: ok");
