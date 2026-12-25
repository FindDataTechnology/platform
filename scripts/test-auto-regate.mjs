// test-auto-regate.mjs — tide-auto-regate-on-settle 1.1
//
// The runner used to leave the card-level verdict to the coordinator: a lane's
// turn settles the card at the gate, and nobody re-ran `tide-regate --role
// <role>` afterwards, so the `byRole` event never landed and the three-role
// chain never admitted (2026-12-12 03:35 dls 三岗链实证). The settle hook is
// four pieces — the switch, the role choice, the argv shape, and the
// never-throw posture — plus the wiring that makes them fire (a settle branch,
// after delivery).
//
// The last test is the one that proves the SHAPE crosses the process boundary:
// the unit tests below it inject `execFile` and can only prove what we *think*
// tide-regate accepts. The real child reads a real temp ledger, decides, and
// writes `task.gate` back — so "argv[1] is the taskId, --db is the pinned
// file" is a measured fact, not a reading of the tool's source.
//
// Run: node --test scripts/test-auto-regate.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  autoRegateArgs,
  autoRegateEnabled,
  autoRegateRoleOf,
  precheckMaySettle,
  runAutoRegate,
} from "./tide-run-backlog.mjs";
import {
  configureWaveLedgerDb,
  createWave,
  createTask,
  listTaskEvents,
} from "../lib/wave-ledger.js";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(scriptDir, "tide-run-backlog.mjs");

test("autoRegateEnabled: on by default; off only on an explicit off value", () => {
  // Same spelling as TIDE_AUTOCOMMIT. Default ON is the point of the hook: an
  // automatic step that needs an opt-in never removes the manual step.
  assert.equal(autoRegateEnabled({}), true, "unset must read as on");
  assert.equal(autoRegateEnabled(null), true, "no env object must read as on");
  for (const off of ["off", "OFF", "0", "false", "FALSE", "no", " off "]) {
    assert.equal(
      autoRegateEnabled({ TIDE_AUTO_REGATE: off }),
      false,
      `TIDE_AUTO_REGATE=${JSON.stringify(off)} must read as off`,
    );
  }
  for (const on of ["on", "1", "true", "yes", ""]) {
    assert.equal(
      autoRegateEnabled({ TIDE_AUTO_REGATE: on }),
      true,
      `TIDE_AUTO_REGATE=${JSON.stringify(on)} must stay on`,
    );
  }
});

test("autoRegateRoleOf: the card's declared role wins, the lane role is the last resort", () => {
  // The claim wrote `taskRoleOf(getTask(taskId))` (server/tide-dispatch.js:442),
  // so re-judging must read the same field — not a second mapping.
  assert.equal(autoRegateRoleOf({ taskRole: "tide-reviewer", laneRole: "tide-implementer" }), "tide-reviewer");
  assert.equal(autoRegateRoleOf({ taskRole: "  tide-reviewer  ", laneRole: "tide-implementer" }), "tide-reviewer");
  // A legacy implement card has no declared role: its claim landed on the
  // historical default `worker`, which is why the lane role is the fallback.
  assert.equal(autoRegateRoleOf({ taskRole: null, laneRole: "tide-verifier" }), "tide-verifier");
  assert.equal(autoRegateRoleOf({ taskRole: "", laneRole: "tide-verifier" }), "tide-verifier");
  assert.equal(autoRegateRoleOf({ taskRole: "   ", laneRole: "tide-verifier" }), "tide-verifier");
  assert.equal(autoRegateRoleOf({ taskRole: 7, laneRole: "tide-verifier" }), "tide-verifier", "a non-string is not a role");
  assert.equal(autoRegateRoleOf({}), null, "nothing declared and no lane role ⇒ the tool's own default");
  assert.equal(autoRegateRoleOf(), null);
});

test("autoRegateArgs: taskId is argv[1], flags come after it", () => {
  const script = "/repo/scripts/tide-regate.mjs";
  assert.deepEqual(autoRegateArgs({ taskId: "bl-x", script }), [script, "bl-x"]);
  assert.deepEqual(
    autoRegateArgs({ taskId: "bl-x", role: "tide-verifier", script }),
    [script, "bl-x", "--role", "tide-verifier"],
  );
  assert.deepEqual(
    autoRegateArgs({ taskId: "bl-x", role: "tide-verifier", dbPath: "/tmp/t.db", script }),
    [script, "bl-x", "--role", "tide-verifier", "--db", "/tmp/t.db"],
  );
  assert.deepEqual(autoRegateArgs({ taskId: "bl-x", dbPath: "/tmp/t.db", script }), [script, "bl-x", "--db", "/tmp/t.db"]);
  // tide-regate reads the FIRST argument that does not start with `--` as the
  // task id. A flag in front of it would make it read the flag's VALUE as the
  // task id — the "no such task" false alarm, on every single card.
  const argv = autoRegateArgs({ taskId: "bl-x", role: "tide-verifier", dbPath: "/tmp/t.db", script });
  assert.equal(argv[1], "bl-x");
  assert.ok(argv[1] && !argv[1].startsWith("--"));
  assert.equal(argv.filter((a) => a === "bl-x").length, 1);
});

test("runAutoRegate: disabled ⇒ ran:false and no child is spawned", () => {
  let calls = 0;
  const res = runAutoRegate({
    taskId: "bl-x",
    role: "tide-verifier",
    dbPath: "/tmp/t.db",
    env: { TIDE_AUTO_REGATE: "off" },
    execFile: () => {
      calls += 1;
      return "";
    },
  });
  assert.deepEqual(res, { ran: false, code: null, output: "", reason: "disabled" });
  assert.equal(calls, 0, "off must not even spawn the child");
});

test("runAutoRegate: pass ⇒ spawns node <regate> <taskId> --role … --db … and reports the output", () => {
  const seen = [];
  const res = runAutoRegate({
    taskId: "bl-x",
    role: "tide-reviewer",
    dbPath: "/tmp/t.db",
    cwd: "/repo/wt",
    env: {},
    execFile: (file, args, opts) => {
      seen.push({ file, args, opts });
      return "verdict: pass\n";
    },
  });
  assert.equal(res.ran, true);
  assert.equal(res.code, 0);
  assert.equal(res.output, "verdict: pass\n");
  assert.equal(res.reason, null);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].file, process.execPath, "must run the same node that runs the runner");
  assert.deepEqual(seen[0].args.slice(1), ["bl-x", "--role", "tide-reviewer", "--db", "/tmp/t.db"]);
  assert.match(seen[0].args[0], /tide-regate\.mjs$/, "the child is the real tool, not a stub verdict writer");
  assert.equal(seen[0].opts.cwd, "/repo/wt");
  assert.equal(seen[0].opts.encoding, "utf8");
  assert.equal(seen[0].opts.timeout, 60_000, "a hung probe must not hang the whole lane");
});

test("runAutoRegate: a failing judgment is REPORTED, never thrown — the run keeps its own verdict", () => {
  // The hook exists to remove a manual step, not to add a new way for a run
  // that delivered real work to go red. Every failure path returns an object.
  const failWith = (extra) => Object.assign(new Error("gate failed"), extra);

  const nonPass = runAutoRegate({
    taskId: "bl-x",
    env: {},
    execFile: () => {
      throw failWith({ status: 2, stdout: "verdict: unknown", stderr: "missing: ci" });
    },
  });
  assert.equal(nonPass.ran, true, "it ran — it just did not pass");
  assert.equal(nonPass.code, 2);
  assert.equal(nonPass.reason, "non_pass");
  assert.match(nonPass.output, /verdict: unknown/);
  assert.match(nonPass.output, /missing: ci/, "stderr must reach the log, not be swallowed");

  const killed = runAutoRegate({
    taskId: "bl-x",
    env: {},
    execFile: () => {
      throw failWith({ status: 128 + 15, signal: "SIGTERM", stdout: "", stderr: "" });
    },
  });
  assert.equal(killed.code, 143);
  assert.equal(killed.reason, "signal:SIGTERM");

  const spawnFailed = runAutoRegate({
    taskId: "bl-x",
    env: {},
    execFile: () => {
      throw failWith({ status: undefined, signal: undefined });
    },
  });
  assert.equal(spawnFailed.code, null);
  assert.equal(spawnFailed.reason, "spawn_failed", "no status + no signal = the child never started");

  const bare = runAutoRegate({
    taskId: "bl-x",
    env: {},
    execFile: () => {
      throw new Error("boom");
    },
  });
  assert.equal(bare.ran, true);
  assert.equal(bare.code, null);
  assert.equal(bare.reason, "spawn_failed");
});

test("runAutoRegate: the REAL child reads the pinned ledger and records task.gate (process boundary)", () => {
  // Everything above injects execFile, so it proves our idea of argv. This one
  // spawns the actual `node scripts/tide-regate.mjs` with a temp ledger on
  // disk: the task must be FOUND (argv[1] parsed as the id, --db resolved to
  // our file) and a `task.gate` event must come back with the role we passed.
  // A wrong argv order or an unpinned db path fails here, not in production.
  const dir = mkdtempSync(path.join(tmpdir(), "auto-regate-"));
  try {
    const dbFile = path.join(dir, "tide.db");
    configureWaveLedgerDb(dbFile);
    const wave = createWave({ capacity: 1, wipMultiplier: 1 });
    const taskId = "bl-auto-regate-probe";
    createTask({
      taskId,
      waveId: wave.waveId,
      changeId: null, // no openspec probe, no verifier note written into the repo
      repo: dir, // a temp dir: no github slug, so the CI probe stays local
      baseSha: "0000000000000000000000000000000000000000",
      branch: "tide/probe",
      fileWhitelist: [],
      acceptance: [{ id: "probe", kind: "file-contains", target: "absent.txt", expect: "x" }],
    });

    const res = runAutoRegate({ taskId, role: "tide-verifier", dbPath: dbFile, cwd: dir });
    assert.equal(res.ran, true);
    assert.notEqual(res.code, null, `child must produce a verdict, got ${res.reason}: ${res.output}`);
    assert.notEqual(res.code, 0, "an unprovable card must not read as pass");
    assert.match(res.output, new RegExp(taskId), "the child must have found the task in the pinned ledger");

    const gateEvents = listTaskEvents(taskId).filter((e) => e.kind === "task.gate");
    assert.equal(gateEvents.length, 1, "the child must write its verdict into the SAME ledger file");
    assert.equal(gateEvents[0].detail.byRole, "verifier", "the role we passed is the recorded provenance");
    assert.ok(["unknown", "fail", "block"].includes(gateEvents[0].detail.verdict));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── merge / 审核 / 验证岗位卡不许被预检 regate 假收口 ──────────────────────
test("precheckMaySettle: merge 与岗位卡永不由预检收口；实现卡可以", () => {
  // merge 卡的判据是 admit，admit 绿只说明「别的卡全 done」，不说明交付进了
  // main。12-22 实测：预检在 worker worktree 上跑 admit 绿 → merge 卡 done，
  // 而交付根本没合进 main。
  assert.equal(precheckMaySettle({ steward: true }), false, "merge 卡的预检 pass 不得直接 done");
  // 岗位卡（review/verify/...）的交付是结论行，不是「acceptance 命令在树满足」。
  // 12-25 component-library-pilot-zhengxin 实测 2.1/3.1 被预检短路成 done，
  // 没起过审核/验证会话，admit 缺的 review/verify 行没人产出。
  assert.equal(precheckMaySettle({ steward: false, role: "tide-reviewer" }), false, "审核卡不得预检收口");
  assert.equal(precheckMaySettle({ steward: false, role: "tide-verifier" }), false, "验证卡不得预检收口");
  assert.equal(precheckMaySettle({ steward: false, role: "tide-steward" }), false, "合并岗不得预检收口");
  assert.equal(precheckMaySettle({ steward: false, role: "tide-implementer" }), true, "实现卡预检全过照常直接 done");
  assert.equal(precheckMaySettle({ steward: false, role: null }), true, "无声明角色（legacy 实现卡）照常直接 done");
  assert.equal(precheckMaySettle({ steward: false }), true, "缺省不是 merge/岗位卡");
  assert.equal(precheckMaySettle(), true, "缺省不是 merge/岗位卡");
  // 接线钉子：预检块必须按角色判定跳过 runAutoRegate。
  const src = readFileSync(RUNNER, "utf8");
  const block = src.indexOf("const steward = isStewardTask(task);");
  assert.ok(block > 0, "预检块必须按 isStewardTask 分流");
  assert.ok(
    src.indexOf("const precheckRole = autoRegateRoleOf({ taskRole: taskRoleOf(task), laneRole: ROLE_AGENTS[ROLE] ?? null });", block) > block,
    "预检块必须解析岗位角色（卡声明优先，其次 lane role）",
  );
  assert.ok(
    src.indexOf("const precheckBlocked = !precheckMaySettle({ steward, role: precheckRole });", block) > block,
    "预检块必须用 precheckMaySettle({ steward, role }) 判定",
  );
  assert.ok(
    src.indexOf("precheckBlocked ? { ran: false, code: null } : runAutoRegate(", block) > block,
    "被挡岗位卡不得跑预检 regate（它的 pass 没有收口资格）",
  );
  assert.ok(
    src.indexOf("if (settledRow?.status === \"done\" && !precheckBlocked)", block) > block,
    "预检收口分支必须同时要求未被岗位卡挡住",
  );
});

test("the runner wires the hook inside the settle branch, after the delivery commit", () => {
  const src = readFileSync(RUNNER, "utf8");
  const branch = src.indexOf('"settled" in outcome');
  assert.ok(branch > 0, "the settle hook must exist in the runner");
  const call = src.indexOf("runAutoRegate({ taskId: task.taskId", branch);
  assert.ok(call > branch, "regate must run from inside the settle branch");
  // The delivery ternary (`: commitDelivery({`) sits ABOVE the settle branch, so
  // the search must start at 0, not at `branch` — starting at `branch` reads -1
  // and "passes" only if the order check is skipped.
  const commit = src.indexOf(": commitDelivery({");
  assert.ok(commit > 0 && commit < call, "the re-judge reads the tree the card delivered");
  // The child runs in runCwd; a relative --db would resolve to a DIFFERENT file
  // there ("no such task" on every card). The path must be pinned first.
  assert.match(src, /dbPath: path\.resolve\(dbPath\)/);
});
