#!/usr/bin/env node
// Probe for the pack verification lane (surface-abilities-and-deeds).
//
// Records one REAL verification run through the internal API, then reads it
// back and asserts the market deeds face will see it. This is the chain probe:
// write path + read path, both through the same service credential.
//
// Env:
//   PACK_PROBE_BASE   gateway base (default http://127.0.0.1:3100)
//   PACK_PROBE_TOKEN  runner service credential (deployConfig token)
//   PACK_PROBE_ID     a pack id that exists in the registry
//
// Exit: 0 = recorded and read back; 1 = any step failed; 2 = missing config.

const base = (process.env.PACK_PROBE_BASE || "http://127.0.0.1:3100").replace(/\/$/, "");
const token = process.env.PACK_PROBE_TOKEN || "";
const packId = process.env.PACK_PROBE_ID || "";
if (!token || !packId) {
  console.error("probe: PACK_PROBE_TOKEN and PACK_PROBE_ID are required");
  process.exit(2);
}
const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };

async function main() {
  const marker = `probe:${Date.now()}`;
  const post = await fetch(`${base}/api/packs/internal/verifications`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ packId, passed: true, total: 1, source: "probe", evidenceRef: marker }),
  });
  if (post.status !== 201) {
    console.error(`probe: record failed ${post.status} ${await post.text().catch(() => "")}`);
    return 1;
  }
  const read = await fetch(`${base}/api/packs/internal/verifications/${encodeURIComponent(packId)}?limit=5`, { headers: auth });
  if (!read.ok) {
    console.error(`probe: read failed ${read.status}`);
    return 1;
  }
  const { runs } = await read.json();
  const found = (runs || []).some((r) => r.evidenceRef === marker && r.passed === true);
  if (!found) {
    console.error("probe: recorded run not visible on read back");
    return 1;
  }
  console.log(`probe: ok — recorded and read back (${marker})`);
  return 0;
}

main().then((code) => process.exit(code)).catch((e) => {
  console.error(`probe: threw ${e?.message || e}`);
  process.exit(1);
});
