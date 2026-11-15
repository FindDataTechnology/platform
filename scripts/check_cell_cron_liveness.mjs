// check_cell_cron_liveness.mjs — cell 内 cron 行的活性闸（只读；EXIT=1 命中，EXIT=2 判不出）。
//
// 背景（2026-11-15）：幕僚长信息早报 tz="Shanghai" 静默 8 天不跑，一切读数"正常"——
// status=scheduled、无 error 行、同 cell 兄弟任务照跑。集群侧的 check_cronjob_health.py
// 只扫 k8s CronJob；cell 内 jobs.json 的 1900+ 行此前零判据。本闸判据是「lastRun 是否
// 跟上最近一轮应触发时刻」，不是 status（scheduled 是愿望，不是事实）。
//
// 三档分得清，别混：
//   STALE       该触发而没触发（含 arm 成功却永不触发）
//   UNPARSEABLE cron/tz 解析不出（正是 tz="Shanghai" 的形态）
//   未到点      createdAt 起第一个触发点还在未来 —— 不是缺陷，不计命中
//
// 自证（--self-test，离线夹具）：停滞 / 健康 / 坏tz / 暂停 / maxRuns满 / 未到点 /
// 从未跑且已错过 / interval 停滞 / interval 健康 —— 红绿各路都要有，省掉红路
// 「所有声明都被判红」与「判据写反」长得一样。
//
// 用法：
//   node scripts/check_cell_cron_liveness.mjs [--root /data/cells] [--jobs-file f.json]...
//   node scripts/check_cell_cron_liveness.mjs --self-test

import fs from "node:fs";
import path from "node:path";

// cron-parser 在仓内走裸名；在 pod 里脚本常被 cp 到 /tmp 跑，退 /app 的绝对路径。
let cronParser;
try {
  cronParser = (await import("cron-parser")).default ?? (await import("cron-parser"));
} catch {
  cronParser = (await import("/app/node_modules/cron-parser/lib/parser.js")).default;
}

const GRACE_MS = 30 * 60 * 1000; // 排期漂移余量：lastRun 落后最近一轮应触发超过 30 分钟即停滞
const UNIT_MS = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 };

function scanJobs(jobs, nowMs, out) {
  for (const j of jobs) {
    out.scanned++;
    if (!j || j.paused) { out.skippedPaused++; continue; }
    if (j.maxRuns != null && (j.runs ?? 0) >= j.maxRuns) { out.skippedCapped++; continue; }
    if (j.status === "completed" || j.status === "expired") { out.skippedRetired++; continue; }
    const lastRunMs = j.lastRun ? Date.parse(j.lastRun) : null;
    if (j.type === "recurring" && j.cron) {
      out.recurring++;
      let it;
      try {
        it = cronParser.parseExpression(j.cron, { tz: j.tz || undefined, currentDate: new Date(nowMs) });
      } catch (err) {
        out.unparseable.push({ id: j.id ?? "?", cron: j.cron, tz: j.tz ?? null, where: "parse", msg: String(err.message).slice(0, 80) });
        continue;
      }
      let prevMs;
      try {
        prevMs = it.prev().getTime();
      } catch (err) {
        // parse 过、算触发点抛 —— tz 只在这里显形（CronDate 查表失败）
        out.unparseable.push({ id: j.id ?? "?", cron: j.cron, tz: j.tz ?? null, where: "next", msg: String(err.message).slice(0, 80) });
        continue;
      }
      if (lastRunMs != null) {
        if (lastRunMs < prevMs - GRACE_MS) {
          out.stale.push({
            id: j.id ?? "?", cron: j.cron, tz: j.tz ?? null,
            lastRun: j.lastRun, lastDue: new Date(prevMs).toISOString(),
            gapH: +((prevMs - lastRunMs) / 3600000).toFixed(1),
            name: j.name ?? null, error: j.error ?? null,
          });
        }
      } else {
        // 从未跑过：以 createdAt 起的第一个触发点为准 —— 还在未来就是未到点，不是缺陷
        const createdMs = j.createdAt ? Date.parse(j.createdAt) : null;
        if (!Number.isFinite(createdMs)) {
          out.stale.push({ id: j.id ?? "?", cron: j.cron, tz: j.tz ?? null, lastRun: null, note: "never-ran-no-anchor", name: j.name ?? null });
          continue;
        }
        let firstMs;
        try {
          firstMs = cronParser.parseExpression(j.cron, { tz: j.tz || undefined, currentDate: new Date(createdMs) }).next().getTime();
        } catch (err) {
          out.unparseable.push({ id: j.id ?? "?", cron: j.cron, tz: j.tz ?? null, where: "first", msg: String(err.message).slice(0, 80) });
          continue;
        }
        if (firstMs <= nowMs - GRACE_MS) {
          out.stale.push({
            id: j.id ?? "?", cron: j.cron, tz: j.tz ?? null, lastRun: null,
            firstDue: new Date(firstMs).toISOString(),
            overdueH: +((nowMs - firstMs) / 3600000).toFixed(1),
            note: "never-ran", name: j.name ?? null, error: j.error ?? null,
          });
        } else {
          out.notDue++;
        }
      }
    } else if (j.type === "recurring" && j.interval) {
      out.recurring++;
      const n = Number(j.interval?.number), unit = j.interval?.unit;
      const stepMs = n * (UNIT_MS[unit] || 0);
      const anchorMs = Date.parse(j.anchor || j.createdAt || "");
      const baseMs = lastRunMs ?? anchorMs;
      if (!(stepMs > 0) || !Number.isFinite(baseMs)) continue;
      if (nowMs - baseMs > stepMs * 1.5 + GRACE_MS) {
        out.stale.push({
          id: j.id ?? "?", cron: `every ${n} ${unit}`, tz: j.tz ?? null,
          lastRun: j.lastRun ?? null, gapH: +((nowMs - baseMs) / 3600000).toFixed(1),
          name: j.name ?? null, error: j.error ?? null,
        });
      }
    }
  }
  return out;
}

function scanRoot(root, nowMs) {
  const out = { scanned: 0, recurring: 0, stale: [], unparseable: [], notDue: 0, skippedPaused: 0, skippedCapped: 0, skippedRetired: 0 };
  const files = [];
  (function walk(dir, depth) {
    if (depth > 5) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (p.endsWith("cron-store/jobs.json")) files.push(p);
    }
  })(root, 0);
  for (const f of files) {
    let d;
    try {
      d = JSON.parse(fs.readFileSync(f, "utf8"));
    } catch (err) {
      out.unparseable.push({ id: f, cron: null, tz: null, where: "file", msg: err.message.slice(0, 80) });
      continue;
    }
    const jobs = Array.isArray(d) ? d : (d.jobs || []);
    if (!Array.isArray(jobs)) { out.unparseable.push({ id: f, cron: null, tz: null, where: "file", msg: "jobs.json is not an array" }); continue; }
    scanJobs(jobs, nowMs, out);
  }
  return out;
}

function print(out, nowMs) {
  console.log(`scanned=${out.scanned} recurring=${out.recurring} stale=${out.stale.length} unparseable=${out.unparseable.length} notDue(skipped)=${out.notDue}`);
  for (const u of out.unparseable) console.log(`  UNPARSEABLE [${u.where}] ${u.id} ${JSON.stringify(u.cron)} tz=${u.tz} | ${u.msg}`);
  for (const s of out.stale.sort((a, b) => (b.gapH ?? b.overdueH ?? 0) - (a.gapH ?? a.overdueH ?? 0))) {
    const gap = s.gapH != null ? `gap=${s.gapH}h` : (s.overdueH != null ? `overdue=${s.overdueH}h` : "");
    const due = s.lastDue ? `lastDue=${s.lastDue}` : (s.firstDue ? `firstDue=${s.firstDue}` : "");
    console.log(`  STALE ${s.id} ${JSON.stringify(s.cron)} tz=${s.tz} lastRun=${s.lastRun} ${due} ${gap} ${s.note ?? ""} ${s.error ? `| error: ${s.error}` : ""}`);
  }
  if (out.stale.length === 0 && out.unparseable.length === 0) console.log("✓ 所有在册 recurring 行都在自己的窗口内");
}

function selfTest() {
  const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "cron-liveness-"));
  const nowMs = Date.now();
  const D = 86_400_000;
  const mk = (id, extra) => ({ id, type: "recurring", paused: false, prompt: "x", history: [], ...extra });
  const cases = [
    ["stale-daily", { jobs: [mk("stale1", { cron: "0 9 * * *", tz: "Asia/Shanghai", lastRun: new Date(nowMs - 10 * D).toISOString(), status: "scheduled" })], wantStale: 1, wantUnparseable: 0 }],
    ["healthy-daily", { jobs: [mk("ok1", { cron: "0 9 * * *", tz: "Asia/Shanghai", lastRun: new Date(nowMs - 3600_000).toISOString(), status: "scheduled" })], wantStale: 0, wantUnparseable: 0 }],
    ["bad-tz", { jobs: [mk("tz1", { cron: "00 09 * * *", tz: "Shanghai", status: "scheduled" })], wantStale: 0, wantUnparseable: 1 }],
    ["paused", { jobs: [mk("p1", { cron: "0 9 * * *", lastRun: new Date(nowMs - 10 * D).toISOString(), paused: true })], wantStale: 0, wantUnparseable: 0 }],
    ["capped", { jobs: [mk("c1", { cron: "0 9 * * *", lastRun: new Date(nowMs - 10 * D).toISOString(), maxRuns: 3, runs: 3 })], wantStale: 0, wantUnparseable: 0 }],
    ["not-due-monthly", { jobs: [mk("m1", { cron: "0 9 1 * *", createdAt: new Date(nowMs - 5 * D).toISOString(), status: "scheduled" })], wantStale: 0, wantUnparseable: 0 }],
    ["never-ran-missed", { jobs: [mk("n1", { cron: "0 9 * * *", createdAt: new Date(nowMs - 5 * D).toISOString(), status: "scheduled" })], wantStale: 1, wantUnparseable: 0 }],
    ["interval-stale", { jobs: [mk("i1", { interval: { number: 6, unit: "hour" }, anchor: new Date(nowMs - 10 * D).toISOString(), createdAt: new Date(nowMs - 10 * D).toISOString(), status: "scheduled" })], wantStale: 1, wantUnparseable: 0 }],
    ["interval-healthy", { jobs: [mk("i2", { interval: { number: 6, unit: "hour" }, anchor: new Date(nowMs - 3600_000).toISOString(), createdAt: new Date(nowMs - 3600_000).toISOString(), status: "scheduled" })], wantStale: 0, wantUnparseable: 0 }],
    ["utc-is-legal", { jobs: [mk("u1", { cron: "00 09 * * *", tz: "UTC", lastRun: new Date(nowMs - 3600_000).toISOString(), status: "scheduled" })], wantStale: 0, wantUnparseable: 0 }],
  ];
  let failed = 0;
  for (const [name, c] of cases) {
    const dir = path.join(tmp, name.replace(/[^a-z0-9-]/g, "_"), "data", "cron-store");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "jobs.json"), JSON.stringify(c.jobs));
    const out = { scanned: 0, recurring: 0, stale: [], unparseable: [], notDue: 0, skippedPaused: 0, skippedCapped: 0, skippedRetired: 0 };
    scanJobs(c.jobs, nowMs, out);
    const okStale = out.stale.length === c.wantStale;
    const okUnparseable = out.unparseable.length === c.wantUnparseable;
    if (okStale && okUnparseable) {
      console.log(`  ✓ ${name}`);
    } else {
      failed++;
      console.log(`  ✗ ${name}: stale=${out.stale.length}(want ${c.wantStale}) unparseable=${out.unparseable.length}(want ${c.wantUnparseable})`);
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  if (failed) { console.log(`self-test: ${failed} failed`); process.exit(1); }
  console.log("self-test: all green");
}

const args = process.argv.slice(2);
const nowMs = Date.now();
if (args.includes("--self-test")) { selfTest(); process.exit(0); }

let out;
const jobsFiles = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--jobs-file") jobsFiles.push(args[++i]);
}
if (jobsFiles.length) {
  out = { scanned: 0, recurring: 0, stale: [], unparseable: [], notDue: 0, skippedPaused: 0, skippedCapped: 0, skippedRetired: 0 };
  for (const f of jobsFiles) {
    const d = JSON.parse(fs.readFileSync(f, "utf8"));
    scanJobs(Array.isArray(d) ? d : (d.jobs || []), nowMs, out);
  }
} else {
  const root = args.includes("--root") ? args[args.indexOf("--root") + 1] : "/data/cells";
  if (!fs.existsSync(root)) {
    console.error(`判不出：${root} 不存在（容器里跑才默认这个路径；本机用 --jobs-file）`);
    process.exit(2);
  }
  out = scanRoot(root, nowMs);
}
print(out, nowMs);
process.exit(out.stale.length || out.unparseable.length ? 1 : 0);
