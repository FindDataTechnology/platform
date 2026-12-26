#!/usr/bin/env node
// Real ACP sandbox probe: starts the local doubao ACP agent through
// openAcpSession with a runtime-assembly boundary, proving that the OS sandbox
// (macOS sandbox-exec) + filtered env still allow a real ACP turn to finish.
//
//   node scripts/probe-acp-sandbox.mjs
//   FACET_ACP_BIN=/path/to/doubao node scripts/probe-acp-sandbox.mjs
//
// The complementary confinement check (outside-cwd writes are denied) is in
// test/runtime-closure-pg.test.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openAcpSession } from "../facet/cli/facet.js";

const bin = process.env.FACET_ACP_BIN || path.join(os.homedir(), ".local/share/doubao-native/node_modules/.bin/doubao");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-acp-sandbox-probe-"));
const agent = {
  command: bin,
  args: ["acp", "serve", "-y"],
  env: {},
  harness: "acp",
  source: "probe",
  origin: "probe",
  credentialKind: "neutral",
};
const credential = { baseUrl: "agent", apiKey: "agent", model: "", env: {}, source: "probe", origin: "probe" };
const report = { probe: "acp-sandbox", binary: bin, cwd: dir, enforcement: null, turn: null, ok: false };
try {
  const opened = await openAcpSession({
    work: dir,
    credential,
    harness: "acp",
    agent,
    sessionId: `facet-sandbox-probe-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
    sandbox: {
      boundary: {
        workspaceWrites: "task-cwd-only",
        hostWrites: "forbidden",
        secrets: "by-reference",
        network: "declared-capabilities-only",
      },
      workspaceRoot: dir,
      allowOsSandbox: true,
    },
  });
  report.enforcement = {
    backend: opened.sandboxEnforcement?.backend ?? null,
    workspaceWrites: opened.sandboxEnforcement?.workspaceWrites ?? null,
    hostWrites: opened.sandboxEnforcement?.hostWrites ?? null,
    secrets: opened.sandboxEnforcement?.secrets ?? null,
    network: opened.sandboxEnforcement?.network ?? null,
  };
  const r = await opened.session.turn("只回复两个字：沙箱", { cwd: dir, maxMs: 120000, hardCapMs: 180000 });
  report.turn = { stopReason: r.stopReason ?? null, text: String(r.text ?? "").slice(0, 120), resumed: r.resumed ?? null };
  await opened.session.stop();
  report.ok =
    r.stopReason === "end_turn" &&
    String(r.text ?? "").trim().length > 0 &&
    opened.sandboxEnforcement?.workspaceWrites === "os-sandbox";
} catch (err) {
  report.error = String(err?.message || err);
}
try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);