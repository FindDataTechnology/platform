#!/usr/bin/env node
// Live probe for harden-acp-runtime-boundary 5.3: a deployment that declares
// context a harness cannot land must FAIL LOUDLY, not serve an agent with the
// persona/skills silently missing.
//
// Runs the real materializer for every ACP harness with the same descriptor
// (persona + one skill). claude-code/codex have native spots and land;
// doubao/kimi have none and must raise CONTEXT_LANDING_UNSUPPORTED with the
// actionable switch. Then re-runs doubao under FACET_CONTEXT_LANDING=degrade to
// prove the escape hatch is real and reported as `degraded`.
//
//   node scripts/probe-context-landing.mjs
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { materializeAcpWorkspace } from "../agent-runner/compose-acp.js";

const quiet = { warn() {}, log() {}, error() {} };
const dir = mkdtempSync(path.join(os.tmpdir(), "probe-landing-"));
const skillFile = path.join(dir, "SKILL.md");
writeFileSync(skillFile, "---\nname: demo\ndescription: demo skill\n---\n\nbody\n");

const entry = (key) => ({
  metadata: {
    persona: "你是部署探针里的角色。",
    skills: ["demo"],
    model: "DeepSeek V4.1 Flash",
  },
  key,
});

const run = (harnessName) => {
  try {
    const out = materializeAcpWorkspace({
      homeRoot: path.join(dir, `home-${harnessName}`),
      agentKey: `probe-${harnessName}`,
      entry: entry(`probe-${harnessName}`),
      skillContents: { demo: { body: "---\nname: demo\ndescription: demo skill\n---\n\nbody\n" } },
      harnessName,
      log: quiet,
    });
    return { ok: true, landing: out.contextLanding, unmapped: out.unmapped };
  } catch (e) {
    return { ok: false, code: e.code, message: e.message, details: e.details };
  }
};

let failures = 0;
const verdict = (scenario, ok, detail) => {
  console.log(`${ok ? "pass" : "fail"} ${scenario}${detail ? `: ${detail}` : ""}`);
  if (!ok) failures += 1;
};

// 1) Harnesses with a native landing spot must land with nothing unmapped.
for (const harnessName of ["claude-code", "codex"]) {
  const r = run(harnessName);
  verdict(
    `us-collab-context-pack.ac-context-landing-native-${harnessName}`,
    r.ok && r.landing === "landed" && (r.unmapped ?? []).length === 0,
    r.ok ? `landing=${r.landing} unmapped=${JSON.stringify(r.unmapped)}` : `threw ${r.code}: ${r.message}`,
  );
}

// 2) Harnesses without one must refuse, and the message has to name the harness,
//    the missing parts and the switch — a bare rejection is not actionable.
for (const harnessName of ["doubao", "kimi"]) {
  const r = run(harnessName);
  const named = !r.ok && r.code === "CONTEXT_LANDING_UNSUPPORTED"
    && r.message.includes(harnessName)
    && r.message.includes("persona")
    && r.message.includes("FACET_CONTEXT_LANDING=degrade")
    && Array.isArray(r.details?.missing) && r.details.missing.includes("skills");
  verdict(
    `us-collab-context-pack.ac-context-landing-refused-${harnessName}`,
    named,
    r.ok ? `landed unexpectedly (landing=${r.landing})` : `${r.code} missing=${JSON.stringify(r.details?.missing)}`,
  );
  if (!r.ok) console.log(`  refusal: ${r.message}`);
}

// 3) The documented escape hatch degrades instead of throwing, and says so.
process.env.FACET_CONTEXT_LANDING = "degrade";
const degraded = run("doubao");
verdict(
  "us-collab-context-pack.ac-context-landing-degrade-switch",
  degraded.ok && degraded.landing === "degraded",
  degraded.ok ? `landing=${degraded.landing}` : `threw ${degraded.code}`,
);
delete process.env.FACET_CONTEXT_LANDING;

process.exit(failures === 0 ? 0 : 1);
