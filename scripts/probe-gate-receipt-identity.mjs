#!/usr/bin/env node
// Probe: a change-level gate receipt must say WHICH machine ran it and must not
// turn "this box has no engine" into pass.
//
//   acc-us-vs-gate-receipt-identity-1  本机无引擎：env_gated 单独成态，不落成 pass
//   acc-us-vs-gate-receipt-identity-2  真有断言才叫 pass；无标记的成功不算断言，失败仍是 fail
//   acc-us-vs-gate-receipt-identity-3  跨机回填：回执按 (change, machine) 并存，只有真跑过的 pass 才升级
//
// Every scenario prints `pass <story>.<scenario>`; any mismatch exits non-zero.
// No network, no engines — this probe tests the receipt model itself.

import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gateVerdictFromReceipt } from "./tide-blueprint.mjs";
import { readReceiptDoc } from "./tide-gate-record.mjs";
import { storyVerdict } from "../lib/story-verdict.js";

const STORY = "us-vs-gate-receipt-identity";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CLI = path.join(HERE, "tide-gate-record.mjs");

const failures = [];
function check(cond, message) {
  if (!cond) failures.push(message);
}

function cli(args) {
  const run = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf8" });
  return { code: run.status, stdout: String(run.stdout ?? ""), stderr: String(run.stderr ?? "") };
}

/** A throwaway repo root with one fixture change whose acceptance is `body`. */
function fixtureRoot(changeId, scenarioId, body) {
  const root = mkdtempSync(path.join(os.tmpdir(), "gate-identity-"));
  const dir = path.join(root, "openspec", "changes", changeId);
  mkdirSync(dir, { recursive: true });
  const probe = "probe.mjs";
  writeFileSync(path.join(root, probe), `${body}\n`);
  const target = `"${process.execPath}" ${probe}`;
  writeFileSync(path.join(dir, "acceptance.yaml"), [
    "scenarios:",
    `  - story: ${STORY}`,
    `    scenario: ${scenarioId}`,
    "    kind: command-succeeds",
    `    target: '${target}'`,
    '    expect: "ok"',
    "",
  ].join("\n"));
  return { root, acceptance: path.join(dir, "acceptance.yaml"), receipts: path.join(root, "receipts.json") };
}

// ── scenario 1: gated is its own state ─────────────────────────────────────
function scenarioOne() {
  const before = failures.length;
  const fx = fixtureRoot("fixture-gated", "acc-us-vs-gate-receipt-identity-1", `
console.log("env_gated ${STORY}: ok-with-explicit-gate");
process.exit(0);
`);
  const res = cli(["--change", "fixture-gated", "--root", fx.root, "--acceptance", fx.acceptance, "--receipts", fx.receipts, "--json"]);
  const summary = JSON.parse(res.stdout || "{}");
  check(res.code === 1, "env_gated 运行必须以非 0 退出（不能让 CI/脚本当成功）");
  check(summary.verdict === "env_gated", `回执判词应为 env_gated，实际 ${summary.verdict}`);
  check(summary.gated === 1, `gatedCount 应为 1，实际 ${summary.gated}`);
  const store = readReceiptDoc(fx.receipts);
  const row = store.receipts.find((r) => r.changeId === "fixture-gated");
  check(Boolean(row), "回执应落盘");
  check(row?.verdict === "env_gated", `落盘判词应为 env_gated，实际 ${row?.verdict}`);
  check(row?.checks?.[0]?.evidence?.items?.[0]?.status === "env_gated", "场景项状态应为 env_gated 而不是 pass");
  check(typeof row?.machine?.id === "string" && row.machine.id.includes(process.platform), `回执必须带机器标识，实际 ${JSON.stringify(row?.machine)}`);
  check(typeof row?.machine?.host === "string" && row.machine.host.length > 0, "回执必须带主机名");
  check(String(row?.checks?.[0]?.evidence?.items?.[0]?.evidence?.stdoutTail ?? "").includes("env_gated"), "证据要保留探针 stdout，便于审计「本机无引擎」");
  check(gateVerdictFromReceipt(row) === "env_gated_pending", "env_gated 回执在台账面必须落成 env_gated_pending");

  // The gated receipt must not verify the story.
  const verdict = storyVerdict(
    {
      id: STORY,
      status: "ready",
      links: { changes: ["fixture-gated"] },
      acceptance: [
        {
          id: "s1",
          given: "g",
          when: "w",
          // biome-ignore lint/suspicious/noThenProperty: Given/When/Then scenario schema uses key "then"
          then: "t",
        },
      ],
    },
    { changes: [{ changeId: "fixture-gated", gateVerdict: gateVerdictFromReceipt(row) }] },
  );
  check(verdict.verdict === "ready", `env_gated 故事必须保持 ready，实际 ${verdict.verdict}`);
  check(verdict.reasons.some((r) => r.code === "device_tail_unverified"), "故事要报 device_tail_unverified");
  check(verdict.envGatedPending.includes("fixture-gated"), "envGatedPending 应含该 change");
  return failures.length === before;
}

// ── scenario 2: pass needs a real assertion ────────────────────────────────
function scenarioTwo() {
  const before = failures.length;
  const marked = fixtureRoot("fixture-pass", "acc-us-vs-gate-receipt-identity-2", `
console.log("pass ${STORY}.acc-us-vs-gate-receipt-identity-2");
process.exit(0);
`);
  const passRes = cli(["--change", "fixture-pass", "--root", marked.root, "--acceptance", marked.acceptance, "--receipts", marked.receipts, "--json"]);
  const passSummary = JSON.parse(passRes.stdout || "{}");
  check(passRes.code === 0, "真断言的 pass 应退出 0");
  check(passSummary.verdict === "pass", `应有断言运行判 pass，实际 ${passSummary.verdict}`);
  check(passSummary.marked === 1, `markedCount 应为 1，实际 ${passSummary.marked}`);

  const silent = fixtureRoot("fixture-silent", "acc-us-vs-gate-receipt-identity-2b", `
process.exit(0);
`);
  const silentRes = cli(["--change", "fixture-silent", "--root", silent.root, "--acceptance", silent.acceptance, "--receipts", silent.receipts, "--json"]);
  const silentSummary = JSON.parse(silentRes.stdout || "{}");
  check(silentSummary.verdict === "pass", "命令成功仍算 pass（不是所有验收都写标记）");
  check(silentSummary.marked === 0, "无标记运行 markedCount 必须为 0，审计能看出没断言");

  const failing = fixtureRoot("fixture-fail", "acc-us-vs-gate-receipt-identity-2c", `
console.log("boom");
process.exit(3);
`);
  const failRes = cli(["--change", "fixture-fail", "--root", failing.root, "--acceptance", failing.acceptance, "--receipts", failing.receipts, "--json"]);
  const failSummary = JSON.parse(failRes.stdout || "{}");
  check(failRes.code === 1, "失败运行必须非 0 退出");
  check(failSummary.verdict === "fail", `失败运行判 fail，实际 ${failSummary.verdict}`);

  // fail outranks gated: a change that both gated and failed is not "just gated".
  const mixed = fixtureRoot("fixture-mixed", "acc-us-vs-gate-receipt-identity-2d", `
console.log("pass ${STORY}.acc-us-vs-gate-receipt-identity-2d");
process.exit(0);
`);
  const acceptance = readFileSync(mixed.acceptance, "utf8") + [
    "  - story: " + STORY,
    "    scenario: acc-us-vs-gate-receipt-identity-2d-2",
    "    kind: command-succeeds",
    "    target: '\"node\" -e \"process.exit(4)\"'",
    '    expect: "ok"',
    "",
  ].join("\n");
  writeFileSync(mixed.acceptance, acceptance);
  const mixedRes = cli(["--change", "fixture-mixed", "--root", mixed.root, "--acceptance", mixed.acceptance, "--receipts", mixed.receipts, "--json"]);
  const mixedSummary = JSON.parse(mixedRes.stdout || "{}");
  check(mixedSummary.verdict === "fail", `有 fail 的场景即使还有 pass 也判 fail，实际 ${mixedSummary.verdict}`);
  return failures.length === before;
}

// ── scenario 3: cross-machine merge ───────────────────────────────────────
function scenarioThree() {
  const before = failures.length;
  const fx = fixtureRoot("fixture-cross", "acc-us-vs-gate-receipt-identity-3", `
console.log("env_gated ${STORY}: ok-with-explicit-gate");
process.exit(0);
`);
  cli(["--change", "fixture-cross", "--root", fx.root, "--acceptance", fx.acceptance, "--receipts", fx.receipts, "--json"]);
  const local = readReceiptDoc(fx.receipts);
  const gatedRow = local.receipts.find((r) => r.changeId === "fixture-cross");

  // A capable machine's run of the SAME change, produced elsewhere.
  const foreign = {
    schema: "tide-change-gates/2",
    receipts: [{
      ...gatedRow,
      verdict: "pass",
      machine: { id: "windows-admin/win32/x64", host: "windows-admin", platform: "win32", arch: "x64", node: "v24.20.0" },
      settledAt: new Date(Date.now() + 60000).toISOString(),
      checks: [{ id: "acceptance", status: "pass", evidence: { items: [{ id: "fixture-cross.s3", status: "pass", evidence: { at: new Date().toISOString(), kind: "command-succeeds", exitCode: 0, command: "probe", gate: "pass", stdoutTail: `pass ${STORY}.acc-us-vs-gate-receipt-identity-3` } }] } }],
      source: { ...gatedRow.source, passCount: 1, gatedCount: 0, failCount: 0 },
    }],
  };
  const foreignFile = path.join(fx.root, "from-windows.json");
  writeFileSync(foreignFile, JSON.stringify(foreign, null, 2));
  const imp = cli(["--import", foreignFile, "--receipts", fx.receipts, "--json"]);
  check(imp.code === 0, `import 应成功：${imp.stderr}`);
  const merged = readReceiptDoc(fx.receipts);
  const rows = merged.receipts.filter((r) => r.changeId === "fixture-cross");
  check(rows.length === 2, `两台机器的回执应并存（实际 ${rows.length} 条）`);
  check(rows.some((r) => r.verdict === "env_gated") && rows.some((r) => r.verdict === "pass"), "既要有本机 gated 也要有能力机的 pass");

  const mapped = rows.map((r) => gateVerdictFromReceipt(r));
  check(mapped.includes("env_gated_pending") && mapped.includes("pass"), `台账面分别映射为 env_gated_pending / pass，实际 ${mapped.join(",")}`);

  // Once the pass receipt exists, the story may upgrade; the gated one alone may not.
  const story = {
    id: STORY,
    status: "ready",
    links: { changes: ["fixture-cross"] },
    acceptance: [
      {
        id: "s3",
        given: "g",
        when: "w",
        // biome-ignore lint/suspicious/noThenProperty: Given/When/Then scenario schema uses key "then"
        then: "t",
      },
    ],
  };
  const gatedOnly = storyVerdict(story, { changes: [{ changeId: "fixture-cross", gateVerdict: "env_gated_pending" }] });
  const withPass = storyVerdict(story, { changes: [{ changeId: "fixture-cross", gateVerdict: "pass" }] });
  check(gatedOnly.reasons.some((r) => r.code === "device_tail_unverified"), "只有 gated 时仍报设备尾巴未验");
  check(!withPass.reasons.some((r) => r.code === "device_tail_unverified"), "能力机 pass 之后不应再报设备尾巴未验");
  check(withPass.verdict !== "blocked", "能力机 pass 不应把故事判红");

  // An unattributable receipt is refused, and the store is untouched.
  const badFile = path.join(fx.root, "no-machine.json");
  writeFileSync(badFile, JSON.stringify({ receipts: [{ changeId: "fixture-cross", verdict: "pass", settledAt: new Date().toISOString() }] }));
  const before2 = readFileSync(fx.receipts, "utf8");
  const bad = cli(["--import", badFile, "--receipts", fx.receipts]);
  check(bad.code === 2, `无机器标识的回执必须拒绝导入（退出 ${bad.code}）`);
  check(bad.stderr.includes("machine identity"), `拒绝理由要明确，实际：${bad.stderr.trim()}`);
  check(readFileSync(fx.receipts, "utf8") === before2, "拒绝导入时不得改动回执库");
  return failures.length === before;
}

const SCENARIOS = {
  "acc-us-vs-gate-receipt-identity-1": scenarioOne,
  "acc-us-vs-gate-receipt-identity-2": scenarioTwo,
  "acc-us-vs-gate-receipt-identity-3": scenarioThree,
};

function main(argv) {
  const at = argv.indexOf("--scenario");
  const wantScenario = at >= 0 ? String(argv[at + 1] ?? "").trim() : "";
  const ids = wantScenario ? [wantScenario] : Object.keys(SCENARIOS);
  let bad = 0;
  for (const id of ids) {
    const fn = SCENARIOS[id];
    if (!fn) {
      console.error(`unknown scenario: ${id}`);
      process.exit(2);
    }
    const start = failures.length;
    try {
      fn();
    } catch (err) {
      failures.push(`${id}: threw ${String(err?.message ?? err)}`);
    }
    const mine = failures.slice(start);
    if (mine.length) {
      bad += 1;
      console.error(`FAIL ${STORY}.${id}`);
      for (const f of mine) console.error(`  ✗ ${f}`);
    } else {
      console.log(`pass ${STORY}.${id}`);
    }
  }
  process.exit(bad === 0 ? 0 : 1);
}

main(process.argv.slice(2));
