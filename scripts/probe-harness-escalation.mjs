#!/usr/bin/env node
// tide-no-deliverable-escalation 2.1 (escalation-rehearsal): rehearse the
// escalation on a THROWAWAY ledger instead of waiting for a real accident.
//
// The fact it rehearses is 1.1's own death (2026-12-14 20:02, 0 files): a
// turn_timeout. In the real dispatcher that round lands ONLY in the settle's
// evidenceRef.rounds — server/tide-dispatch.js:566-571 pushes the round and
// breaks BEFORE the task.convergence write at :613. So the fixture is two
// settles of reason "incomplete" whose evidenceRef.rounds carry
// reason:"turn_timeout", and a card left ready for redispatch.
//
// It then asks the REAL resolveCardHarness (scripts/tide-run-backlog.mjs) what
// the next dispatch would run, and requires:
//   harness=claude, via=no-deliverable-escalation, and a written
//   task.harness_escalated event with detail.to=claude.
// exit 0 only when every assertion holds; any failed assertion → exit 1 (the
// gate reads exit>0 as fail — acceptance.js:192-207; waiting for a real
// incident would make this criterion sequence-dependent, i.e. always red).
//
// Run: node scripts/probe-harness-escalation.mjs

import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as waveLedger from "../lib/wave-ledger.js";
import {
  ESCALATE_TO,
  ESCALATE_VIA,
  ESCALATION_EVENT,
  recordEscalationEvent,
} from "../lib/no-deliverable-escalation.js";
import { resolveCardHarness } from "./tide-run-backlog.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TASK_ID = "bl-rehearsal--1.1";
const AGENT = "backlog-doubao";
const TIMEOUT_ROUND_MS = 20 * 60 * 1000; // doubao's real per-turn deadline

let failures = 0;
function check(label, ok, detail = null) {
  if (ok) {
    console.log(`✓ ${label}`);
    return true;
  }
  failures += 1;
  console.log(`✗ ${label}${detail ? ` — ${detail}` : ""}`);
  return false;
}

const dir = mkdtempSync(path.join(os.tmpdir(), "tide-escalation-rehearsal-"));
try {
  waveLedger.configureWaveLedgerDb(path.join(dir, "rehearsal.db"));

  const acceptance = [{ id: "escalation-rehearsal", kind: "command-succeeds", command: "node scripts/probe-harness-escalation.mjs" }];
  const files = ["openspec/changes/tide-no-deliverable-escalation/**"];
  const wave = waveLedger.createWave({ capacity: 1, customId: "wv-rehearsal" });
  waveLedger.createTask({
    taskId: TASK_ID,
    waveId: wave.waveId,
    repo: REPO_ROOT,
    baseSha: "rehearsal-base-sha",
    branch: "drive/no-deliverable-escalation",
    fileWhitelist: files,
    acceptance,
    kind: "verify",
    card: { source: { tide: { role: "tide-verifier", harness: "doubao", acceptance, files } } },
  });

  // Two dispatches that each died by turn_timeout, exactly as the runner
  // records them: settle reason is the terminal "incomplete"; the timeout
  // lives in evidenceRef.rounds[].reason.
  for (let n = 1; n <= 2; n += 1) {
    check(`round ${n}: card offered`, waveLedger.offerTask(TASK_ID).ok === true);
    const claimed = waveLedger.claimTask(TASK_ID, { agent: AGENT, role: "tide-verifier" });
    if (!check(`round ${n}: claimed`, claimed.ok === true, JSON.stringify(claimed))) break;
    waveLedger.startTask(TASK_ID, { agent: AGENT });
    const settled = waveLedger.settleTask(TASK_ID, {
      agent: AGENT,
      reason: "incomplete",
      evidenceRef: {
        runner: "acp",
        attempt: claimed.claim.attempt,
        rounds: [{ round: 1, verdict: "not_converged", reason: "turn_timeout", stopReason: "timeout", timeoutMs: TIMEOUT_ROUND_MS }],
        label: "turn_timeout",
        turnOutcome: "turn_timeout",
      },
    });
    check(`round ${n}: settled incomplete with a turn_timeout round`, settled.ok === true, JSON.stringify(settled));
  }

  const task = waveLedger.getTask(TASK_ID);
  const events = waveLedger.listTaskEvents(TASK_ID);
  const timeoutSettles = events.filter(
    (e) => e.kind === "task.settled" && (e.detail?.evidenceRef?.rounds ?? []).some((r) => r?.reason === "turn_timeout"),
  );
  const convergence = events.filter((e) => e.kind === "task.convergence");
  check("fixture: 2 settle records carry turn_timeout only in evidenceRef.rounds", timeoutSettles.length === 2, `got ${timeoutSettles.length}`);
  check("fixture: card is ready for redispatch", task?.status === "ready", `status=${task?.status}`);
  console.log(`  (task.convergence events on this face: ${convergence.length} — the timeout path breaks before writing one)`);

  // The real judge: the same resolver the admit loop and the facet turn use.
  const got = resolveCardHarness(task, { listEvents: (id) => waveLedger.listTaskEvents(id) });
  check(`resolveCardHarness → harness=${ESCALATE_TO}`, got.harness === ESCALATE_TO, `got harness=${got.harness} via=${got.via}`);
  check(`resolveCardHarness → via=${ESCALATE_VIA}`, got.via === ESCALATE_VIA, `got via=${got.via}`);

  const wrote = got.escalation
    ? recordEscalationEvent((id, kind, opts) => waveLedger.recordTaskEvent(id, kind, opts), {
      taskId: TASK_ID,
      attempt: task?.attempt ?? null,
      escalation: got.escalation,
    })
    : false;
  check("task.harness_escalated event written", wrote === true, "resolveCardHarness returned no escalation");

  const escalationEvents = waveLedger.listTaskEvents(TASK_ID).filter((e) => e.kind === ESCALATION_EVENT);
  const last = escalationEvents[escalationEvents.length - 1] ?? null;
  check("event detail.to=claude", last?.detail?.to === ESCALATE_TO, JSON.stringify(last?.detail ?? null));
  check("event detail.from=doubao", last?.detail?.from === "doubao", JSON.stringify(last?.detail ?? null));
  check("event detail.streak=2", last?.detail?.streak === 2, JSON.stringify(last?.detail ?? null));
} finally {
  waveLedger.closeWaveDb();
  rmSync(dir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\nREHEARSAL FAILED: ${failures} assertion(s) did not hold`);
  process.exit(1);
}
console.log("\nREHEARSAL PASSED: 2× turn_timeout settle records → claude (no-deliverable-escalation), event landed");
