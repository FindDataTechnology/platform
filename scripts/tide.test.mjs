#!/usr/bin/env node
// ── tide CLI surface + skill-human-surface regression tests ─────────────────
//
// Why this file exists (openspec:tide-human-surface): the `tide` command is a
// thin wrapper over a bundle that a parallel session can break without any test
// noticing — during the change's own investigation `facet: Dynamic require of
// "fs" is not supported` took the command down and nothing went red. So the
// help surface is exercised by SPAWNING the real wrapper (exit codes and output
// bytes, not a mock), and the human-rendering functions are pinned with pure
// fixtures (duplicate change, empty wave, more waves than the default window).
//
//   node --test scripts/tide.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  applyFix,
  checkSync,
  FIX_HINT,
  frontmatterVersion,
  packSkills,
} from "./check-tide-skill-sync.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIDE = path.join(REPO, "scripts", "tide.mjs");
const SYNC = path.join(REPO, "scripts", "check-tide-skill-sync.mjs");
const PACK = path.join(REPO, "packs", "tide-guide");
const tmpRoot = mkdtempSync(path.join(tmpdir(), "tide-surface-"));
after(() => { /* tmpdir is small; the OS reaps it. Keeping it aids post-mortem */ });

/**
 * Load scripts/tide.mjs LAZILY. It is a static import on purpose not — a broken
 * wrapper (the `Dynamic require of "fs"` incident) would then kill the whole
 * file, and a file-level red cannot show which assertions fired. Lazy loading
 * makes each case fail on its own name, which is the evidence a reviewer reads.
 */
let tideModule = null;
const tide = async () => (tideModule ??= await import("./tide.mjs"));

/** Run the real tide wrapper against a throwaway ledger. */
function runTide(args, dbFile = path.join(tmpRoot, "cli.db")) {
  // `--db` is only valid AFTER a subcommand (argv[0] is the verb), so a bare
  // invocation is steered to the temp ledger through TIDE_DB instead.
  const extra = args.length ? ["--db", dbFile] : [];
  return spawnSync(process.execPath, [TIDE, ...args, ...extra], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, TIDE_DB: dbFile },
  });
}

/** A ledger stand-in for the pure renderers. */
function fakeLedger({ waves = {}, tasks = {} } = {}) {
  return {
    getWaveLedger: (id) => waves[id] ?? null,
    listTaskLedger: (id) => tasks[id] ?? [],
  };
}

const task = (over = {}) => ({
  taskId: "bl-facet-components",
  changeId: "facet-components",
  status: "ready",
  gate: null,
  card: { title: "facet-components" },
  ...over,
});

// ── 1. help surface: three cases through the real wrapper ───────────────────

test("bare `tide` prints usage and exits 0", () => {
  const r = runTide([]);
  assert.equal(r.status, 0, `退出码应为 0，实得 ${r.status}；stderr=${r.stderr}`);
  assert.match(r.stdout, /用法: tide/);
  assert.doesNotMatch(r.stderr, /未知子命令/);
});

test("`tide help` and `tide --help` are not usage errors", () => {
  for (const flag of ["help", "--help"]) {
    const r = runTide([flag]);
    assert.equal(r.status, 0, `tide ${flag} 退出码应为 0，实得 ${r.status}；stderr=${r.stderr}`);
    assert.match(r.stdout, /用法: tide/, `tide ${flag} 应打印用法`);
  }
});

test("unknown subcommand is an error that points at `tide help`", () => {
  const r = runTide(["nonsense"]);
  assert.notEqual(r.status, 0, "未知子命令必须非零退出");
  assert.match(r.stderr, /未知子命令/);
  assert.match(r.stderr, /tide help/);
});

// ── 2. rendering functions: pure fixtures, negative cases included ──────────

test("changeIdentities dedupes by changeId and falls back to the id for a titless card", async () => {
  const { changeIdentities } = await tide();
  const merged = changeIdentities([
    task({ taskId: "a", card: { title: "facet-components" } }),
    task({ taskId: "b", card: { title: "facet-components" } }),
    task({ taskId: "c", changeId: "tide-ask", card: {} }),
    task({ taskId: "d", changeId: null }),
  ]);
  assert.deepEqual(merged, [
    { changeId: "facet-components", title: "facet-components" },
    { changeId: "tide-ask", title: "tide-ask" },
  ], "同一 change 两张卡只算一条；无 title 的卡回退 changeId；无 changeId 的卡不计");
});

test("changeIdentities takes the real title when a sibling card has one", async () => {
  const { changeIdentities } = await tide();
  const [only] = changeIdentities([
    task({ taskId: "a", card: {} }),
    task({ taskId: "b", card: { title: "Facet 组件" } }),
  ]);
  assert.equal(only.title, "Facet 组件", "先遇到的无 title 卡不应把真 title 挡住");
});

test("waveSummary carries changes[] and stays a superset of the old row", async () => {
  const { waveSummary } = await tide();
  const ledger = fakeLedger({
    waves: { w1: { waveId: "w1", fleetId: "tide-backlog", status: "closed", capacity: 4 } },
    tasks: { w1: [task(), task({ taskId: "bl-two" })] },
  });
  const row = waveSummary(ledger, "w1");
  assert.deepEqual(row.changes, [{ changeId: "facet-components", title: "facet-components" }]);
  assert.equal(row.tasks, 2);
  assert.deepEqual(row.counts, { ready: 2 });
  assert.equal(row.live, false);
});

test("waveSummary survives an empty wave and an unreadable task list", async () => {
  const { waveSummary } = await tide();
  const empty = waveSummary(fakeLedger({ waves: { w2: { status: "closed" } } }), "w2");
  assert.deepEqual(empty.changes, []);
  assert.equal(empty.tasks, 0);
  const broken = waveSummary({ getWaveLedger: () => null, listTaskLedger: () => { throw new Error("no table"); } }, "w3");
  assert.equal(broken.tasks, 0);
  assert.deepEqual(broken.changes, []);
});

test("waveHumanLine leads with the change name and parks the wave id in parens", async () => {
  const { waveHumanLine } = await tide();
  const line = waveHumanLine({
    waveId: "backlog-1796902416147", fleetId: "tide-backlog", status: "closed",
    tasks: 1, counts: { ready: 1 }, changes: [{ changeId: "facet-components", title: "facet-components" }], live: false,
  });
  assert.ok(line.startsWith("facet-components"), `行首必须是 change 名：${line}`);
  assert.match(line, /ready=1\/1/);
  assert.match(line, /\[closed\]/);
  assert.ok(line.endsWith("(backlog-1796902416147 · tide-backlog)"), `行尾括号应是 id · fleet：${line}`);
  assert.doesNotMatch(line, /^backlog-/, "内部 id 不得出现在行首");
});

test("waveHumanLine marks empty waves and live waves honestly", async () => {
  const { waveHumanLine } = await tide();
  const empty = waveHumanLine({ waveId: "backlog-1", fleetId: null, status: "closed", tasks: 0, counts: {}, changes: [] });
  assert.match(empty, /^—  tasks=0/);
  const live = waveHumanLine({ waveId: "backlog-2", fleetId: "lane-a", status: "open", tasks: 1, counts: { running: 1 }, changes: [{ changeId: "x", title: "x" }], live: true });
  assert.match(live, /\[LIVE\]/);
  assert.match(live, /lane-a/);
});

test("taskHumanLine leads with the change name, keeps status and gate, ends with (taskId)", async () => {
  const { taskHumanLine } = await tide();
  const line = taskHumanLine(task({ gate: { verdict: "pass" } }));
  assert.ok(line.startsWith("facet-components"), line);
  assert.match(line, /\[ready\]/);
  assert.match(line, /gate=pass/);
  assert.ok(line.endsWith("(bl-facet-components)"), line);
  const unjudged = taskHumanLine(task());
  assert.match(unjudged, /gate=未判/, "台账没有 gate 时要如实说「未判」，不是编一个 verdict");
});

test("gateView falls back to the last task.gate event when the row carries none", async () => {
  const { gateView } = await tide();
  const events = [
    { kind: "task.created", detail: {} },
    { kind: "task.gate", detail: { verdict: "unknown", missing: ["ci"], checks: [{ id: "ci", status: "unknown" }] } },
  ];
  const g = gateView(task(), events);
  assert.equal(g.verdict, "unknown");
  assert.deepEqual(g.missing, ["ci"]);
  assert.equal(gateView(task({ gate: { verdict: "pass" } }), events).verdict, "pass", "台账行优先于事件");
  assert.equal(gateView(task(), []).verdict, null);
});

test("showHumanLines answers 能不能合/下一步/runCwd and folds events to ten", async () => {
  const { showHumanLines } = await tide();
  const events = Array.from({ length: 13 }, (_, i) => ({ kind: "task.transition", at: new Date(1_700_000_000_000 + i * 1000).toISOString(), detail: { i } }));
  const lines = showHumanLines(
    task({ gate: { verdict: "unknown", missing: ["ci"] }, card: { title: "facet-components", source: { tide: { runCwd: "/tmp/wt" } } } }),
    events,
  );
  assert.doesNotMatch(lines[0], /^\{/, "人读模式不得以裸 JSON 开头");
  assert.ok(lines.some((l) => l.startsWith("gate: unknown")), lines.join("\n"));
  assert.ok(lines.some((l) => l.startsWith("下一步: ")), lines.join("\n"));
  assert.ok(lines.some((l) => l === "runCwd: /tmp/wt"), lines.join("\n"));
  assert.ok(lines.some((l) => l.includes("共 13 条") && l.includes("显示最近 10 条")), "事件默认折叠到 10 条");
  assert.equal(lines.length, 4 + 1 + 10, "摘要头 4 行 + 事件标题 + 10 条事件");

  const all = showHumanLines(task({ gate: { verdict: "pass" } }), events, { all: true });
  assert.equal(all.length, 4 + 1 + 13, "--all 给全部事件");
  assert.ok(all.some((l) => l.includes("能合")), "pass 的下一步要说能合");
});

test("showHumanLines says so when runCwd was never recorded", async () => {
  const { showHumanLines } = await tide();
  const lines = showHumanLines(task(), []);
  assert.ok(lines.some((l) => l.startsWith("runCwd: (无记录")), lines.join("\n"));
  assert.ok(lines.some((l) => l === "事件: （无）"));
});

test("limitWaves defaults to ten and --all lifts it", async () => {
  const { DEFAULT_WAVE_LIMIT, limitWaves } = await tide();
  const ids = Array.from({ length: 12 }, (_, i) => `backlog-${i}`);
  assert.equal(limitWaves(ids).length, DEFAULT_WAVE_LIMIT);
  assert.deepEqual(limitWaves(ids), ids.slice(0, 10), "取最近 10 个（listWaves 已是新→旧）");
  assert.equal(limitWaves(ids, { all: true }).length, 12);
  assert.deepEqual(limitWaves([]), []);
});

// ── 3. CLI against a real (throwaway) ledger: the samples skills quote ──────

test("CLI human surface against a real ledger: identity first, 10-row default, --all, show head", () => {
  const dbFile = path.join(tmpRoot, "integration.db");
  // A fresh ledger has to be built through the real API, not hand-written rows.
  const built = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { closeWave, createWave, createTask, configureWaveLedgerDb } from ${JSON.stringify(path.join(REPO, "lib", "wave-ledger.js"))};
    configureWaveLedgerDb(process.env.DB);
    const ids = [];
    for (let i = 0; i < 12; i += 1) {
      const id = "backlog-" + (1000000000000 + i);
      // One fleet allows one OPEN wave, so close each as we go; the last stays
      // open to prove the [LIVE]/open rendering still reads a real wave.
      createWave({ customId: id, fleetId: i === 11 ? "lane-new" : "tide-backlog" });
      ids.push(id);
      if (i < 11) closeWave(id);
      await new Promise((r) => setTimeout(r, 3));
    }
    const last = ids[ids.length - 1];
    createTask({
      taskId: "bl-facet-components", waveId: last, changeId: "facet-components",
      repo: "/tmp/repo", baseSha: "deadbeef", branch: "main",
      acceptance: [{ id: "a", text: "done" }], card: { title: "facet-components", source: { tide: { runCwd: "/tmp/wt" } } },
    });
    createTask({
      taskId: "bl-dup", waveId: last, changeId: "facet-components",
      repo: "/tmp/repo", baseSha: "deadbeef", branch: "main",
      acceptance: [{ id: "a", text: "done" }], card: { title: "facet-components" },
    });
  `], { encoding: "utf8", env: { ...process.env, DB: dbFile }, timeout: 60_000 });
  assert.equal(built.status, 0, `建库失败：${built.stderr}`);

  const json = runTide(["status", "--json"], dbFile);
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.waves.length, 12, "--json 给全量，不受默认 10 条影响");
  const newest = parsed.waves[0];
  assert.deepEqual(newest.changes, [{ changeId: "facet-components", title: "facet-components" }], "12 张卡同 change 只归并出一条");
  assert.equal(newest.fleetId, "lane-new");

  const def = runTide(["status"], dbFile);
  assert.equal(def.status, 0, def.stderr);
  const waveLines = def.stdout.split("\n").filter((l) => l.includes("backlog-"));
  assert.equal(waveLines.length, 10, `默认只列 10 个波次，实得 ${waveLines.length}`);
  assert.ok(waveLines[0].startsWith("facet-components"), `首行应带 change 名：${waveLines[0]}`);
  assert.match(def.stdout, /--all 看全部/, "被截断时要告诉人怎么看全部");

  const all = runTide(["status", "--all"], dbFile);
  assert.equal(all.stdout.split("\n").filter((l) => l.includes("backlog-")).length, 12);

  const list = runTide(["list", "--wave", newest.waveId], dbFile);
  assert.equal(list.status, 0, list.stderr);
  const taskLines = list.stdout.split("\n").filter((l) => l.trim().startsWith("facet-components"));
  assert.equal(taskLines.length, 2);
  // Order-independent: two tasks share the changeId; which renders first
  // depends on the ledger's row order (creation timestamp / tie-break), which
  // is not this test's subject. Both must be present.
  assert.ok(taskLines.some((l) => l.includes("(bl-facet-components)")), list.stdout);
  assert.ok(taskLines.some((l) => l.includes("(bl-dup)")), list.stdout);
  assert.match(list.stdout, /# facet-components  \(/);

  const listJson = runTide(["list", "--json"], dbFile);
  assert.equal(JSON.parse(listJson.stdout).waves.length, 12, "list --json 也不限量");

  const show = runTide(["show", "bl-facet-components"], dbFile);
  assert.equal(show.status, 0, show.stderr);
  assert.doesNotMatch(show.stdout, /^\s*\{/m, "人读 show 不得吐裸 JSON");
  assert.match(show.stdout, /下一步: /);
  assert.match(show.stdout, /runCwd: \/tmp\/wt/);

  const showJson = runTide(["show", "bl-facet-components", "--json"], dbFile);
  assert.equal(showJson.status, 0, showJson.stderr);
  assert.equal(JSON.parse(showJson.stdout).task.runCwd, "/tmp/wt", "--json 仍给结构化面");
});

// ── 4. skill sync gate: fixture, one-byte negative, version drift, --fix ────

function makeSyncFixture({ installedVersion = "1.4.0", mutateInstalled = null, withReference = true } = {}) {
  const root = mkdtempSync(path.join(tmpRoot, "sync-"));
  const packDir = path.join(root, "pack");
  const installedDir = path.join(root, "installed");
  mkdirSync(path.join(packDir, "skills", "tide-demo"), { recursive: true });
  mkdirSync(path.join(installedDir, "tide-demo"), { recursive: true });
  writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({
    id: "tide-demo", version: "1.4.0", skills: [{ name: "tide-demo" }],
  }));
  const body = (version) => `---\nname: tide-demo\ndescription: demo\nmetadata:\n  version: "${version}"\n---\n\n# demo\n`;
  writeFileSync(path.join(packDir, "skills", "tide-demo", "SKILL.md"), body("1.4.0"));
  writeFileSync(path.join(installedDir, "tide-demo", "SKILL.md"), body(installedVersion));
  if (withReference) {
    mkdirSync(path.join(packDir, "skills", "tide-demo", "references"), { recursive: true });
    writeFileSync(path.join(packDir, "skills", "tide-demo", "references", "internals.md"), "# internals\n");
    mkdirSync(path.join(installedDir, "tide-demo", "references"), { recursive: true });
    writeFileSync(path.join(installedDir, "tide-demo", "references", "internals.md"), "# internals\n");
  }
  if (mutateInstalled) mutateInstalled(path.join(installedDir, "tide-demo"));
  return { packDir, installedDir };
}

test("sync gate passes on identical trees", () => {
  const { packDir, installedDir } = makeSyncFixture();
  const r = checkSync({ packDir, installedDir });
  assert.equal(r.ok, true, JSON.stringify(r.violations));
  assert.deepEqual(r.skills, ["tide-demo"]);
});

test("sync gate goes red when one installed byte differs (negative self-proof)", () => {
  const { packDir, installedDir } = makeSyncFixture({
    mutateInstalled: (dir) => writeFileSync(path.join(dir, "SKILL.md"), `${readFileSync(path.join(dir, "SKILL.md"), "utf8")}x`),
  });
  const r = checkSync({ packDir, installedDir });
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.kind === "content" && v.file === "SKILL.md"));

  const cli = spawnSync(process.execPath, [SYNC, "--pack", packDir, "--installed", installedDir], { encoding: "utf8" });
  assert.equal(cli.status, 1, "漂移必须非零退出");
  assert.match(cli.stdout, /内容不同/);
  assert.ok(cli.stdout.includes(FIX_HINT), "必须给一行可执行的修复命令");
});

test("sync gate goes red on a version drift, a missing reference file, and an extra file", () => {
  const versionDrift = checkSync(makeSyncFixture({ installedVersion: "1.2.0" }));
  assert.equal(versionDrift.ok, false);
  assert.ok(versionDrift.violations.some((v) => v.kind === "version"), JSON.stringify(versionDrift.violations));

  const { packDir, installedDir } = makeSyncFixture();
  writeFileSync(path.join(installedDir, "tide-demo", "stray.md"), "old\n");
  const extra = checkSync({ packDir, installedDir });
  assert.equal(extra.ok, false);
  assert.ok(extra.violations.some((v) => v.kind === "extra" && v.file === "stray.md"));

  const noRef = makeSyncFixture();
  writeFileSync(path.join(noRef.installedDir, "tide-demo", "references", "internals.md"), "");
  const missing = checkSync(noRef);
  assert.equal(missing.ok, false);
  assert.ok(missing.violations.some((v) => v.kind === "content" && v.file === "references/internals.md"));
});

test("--fix materializes the whole skill tree and converges", () => {
  const { packDir, installedDir } = makeSyncFixture({ installedVersion: "1.2.0" });
  writeFileSync(path.join(installedDir, "tide-demo", "stray.md"), "old\n");
  const before = checkSync({ packDir, installedDir });
  assert.equal(before.ok, false);

  const actions = applyFix({ packDir, installedDir });
  assert.ok(actions.some((a) => a.action === "removed" && a.file === "stray.md"), JSON.stringify(actions));
  const after = checkSync({ packDir, installedDir });
  assert.equal(after.ok, true, JSON.stringify(after.violations));

  const cli = spawnSync(process.execPath, [SYNC, "--pack", packDir, "--installed", installedDir], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /一致/);
});

// ── 5. the shipped skill surface keeps the human contract ──────────────────

const LIMITS = { "tide-status": 45, "tide-merge": 60, "tide-dispatch": 60, "tide-ask": 30, "tide-pack-change": 60 };
const BLACKLIST = ["assertMergeAllowed", "MERGE_REQUIRES_CONDUCTOR", "env_gated_pending", "TIDE_SESSION_MAX", "pairId", "queueHealth"];

/**
 * Which references file holds each skill's agent-facing detail. Kept as a table
 * (not a name-derived guess) so a fifth skill can't be added to LIMITS and then
 * be silently exempt from the internals check: the parity assertion below reads
 * all three tables.
 */
const REFERENCES = {
  "tide-status": "gate-verdicts.md",
  "tide-merge": "merge-internals.md",
  "tide-dispatch": "dispatch-internals.md",
  "tide-ask": "ask-internals.md",
  "tide-pack-change": "pack-change-internals.md",
};

function bodyLines(file) {
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");
  const close = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  assert.ok(close > 0, `${file} 没有 frontmatter`);
  // Same arithmetic as `wc -l` minus the frontmatter block: the blank separator
  // line after `---` belongs to the body and is counted.
  return lines.length - (close + 1) - (text.endsWith("\n") ? 1 : 0);
}

test("every tide skill body stays inside its line budget and drops the blacklisted jargon", () => {
  for (const [name, limit] of Object.entries(LIMITS)) {
    const file = path.join(PACK, "skills", name, "SKILL.md");
    const lines = bodyLines(file);
    assert.ok(lines <= limit, `${name}/SKILL.md 正文 ${lines} 行，超过 ${limit} 行上限`);
    const body = readFileSync(file, "utf8");
    for (const word of BLACKLIST) {
      assert.ok(!body.includes(word), `${name}/SKILL.md 正文出现内部术语 ${word}——它属于 references/`);
    }
    assert.match(body, /references\/[\w-]+\.md（agent 用）/, `${name}/SKILL.md 末尾缺统一指针`);
  }
});

test("every skill's internals really are in references/ (信息不丢失)", () => {
  const need = {
    "tide-status": ["gate 四态", "queueHealth", "file-whitelist", "maxLive"],
    "tide-merge": ["assertMergeAllowed", "MERGE_REQUIRES_CONDUCTOR", "env_gated_pending", "unpaired_cross_repo"],
    "tide-dispatch": ["--fleet", "TIDE_SESSION_MAX", "REPO_IN_FLIGHT", "pairId"],
    "tide-ask": ["TASK_RUN_CWD_MISSING", "facetSessionId", "--resume"],
    "tide-pack-change": ["template.json", "cast --check", "TIDE_ROLE_TOOLS", "provenance"],
  };
  assert.deepEqual(Object.keys(need).sort(), Object.keys(LIMITS).sort(), "need 与 LIMITS 必须覆盖同一批技能，否则新技能漏检");
  assert.deepEqual(Object.keys(REFERENCES).sort(), Object.keys(LIMITS).sort(), "REFERENCES 与 LIMITS 必须覆盖同一批技能，否则行数闸静默跳过");
  for (const [name, needles] of Object.entries(need)) {
    const dir = path.join(PACK, "skills", name, "references");
    const text = readFileSync(path.join(dir, REFERENCES[name]), "utf8");
    for (const n of needles) assert.ok(text.includes(n), `${name} references 缺 ${n}`);
  }
});

test("manifest and the five frontmatter versions are one number, and skills[] matches disk", () => {
  const { version, skills } = packSkills(PACK);
  assert.equal(version, "1.5.0");
  const onDisk = ["tide-ask", "tide-dispatch", "tide-merge", "tide-pack-change", "tide-status"];
  assert.deepEqual([...skills].sort(), onDisk);
  for (const name of onDisk) {
    const v = frontmatterVersion(readFileSync(path.join(PACK, "skills", name, "SKILL.md"), "utf8"));
    assert.equal(v, version, `${name} frontmatter version ${v} 与 manifest ${version} 不一致`);
  }
});

test("skill samples quote change names, never a bare internal id", () => {
  const status = readFileSync(path.join(PACK, "skills", "tide-status", "SKILL.md"), "utf8");
  assert.match(status, /facet-components  ready=1\/1  \[closed\]  \(backlog-/, "status 样例行首应是 change 名、id 在括号");
  assert.match(status, /# facet-components  \(backlog-/, "list 样例的波次头应带 change 名");
  const ask = readFileSync(path.join(PACK, "skills", "tide-ask", "SKILL.md"), "utf8");
  assert.match(ask, /facet-components  · \[ready\]  \(bl-facet-components\)/, "ask 样例应与 show 实跑一致");
});
