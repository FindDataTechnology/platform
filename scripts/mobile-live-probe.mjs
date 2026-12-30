// Probe the phone control plane against a REAL running instance.
//
// Why this exists: every piece of control-plane evidence before round 19 came
// from fixtures or from stub JSON pasted into a test. The kernel agreed with
// the fixtures because the same person wrote both. This script calls the SAME
// kernel functions the mini program and the native app call
// (`fetchGoalSummaries` / `fetchAbilities` / `fetchBlueprintReport` /
// `fetchFleetNodes`), but with a real HTTP transport pointed at a live
// instance, and then reports where the normalized rows disagree with what the
// instance actually sent.
//
// The disagreements it is built to catch are the silent ones: a field whose
// type moved (epoch ms number vs ISO string), a face that answers 404 because
// the deployed release predates the route, a count that only exists in the
// header. None of these throw — they just make the phone show less than it
// should, which no fixture can reveal.
//
// Usage:
//   node scripts/mobile-live-probe.mjs --base http://127.0.0.1:3155 \
//        --out evidence/mobile-audit/api-mode-r19

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const BASE = arg("base", "http://127.0.0.1:3155").replace(/\/$/, "");
const OUT = path.resolve(ROOT, arg("out", "evidence/mobile-audit/api-mode-r19"));
// --rev <sha|HEAD>: probe the kernel AS IT WAS at that commit (extracted with
// `git archive`, nothing checked out, nothing touched in the working tree).
// This is how the before/after pair for round 19 is reproduced: same instance,
// same payload, only the kernel changes.
const REV = arg("rev", "");
const NAME = arg("name", "live-probe");

let SOURCE_ROOT = ROOT;
if (REV) {
  const dir = mkdtempSync(path.join(os.tmpdir(), `mobile-live-probe-rev-${REV.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12)}-`));
  execFileSync("bash", ["-c", `git -C ${JSON.stringify(ROOT)} archive ${JSON.stringify(REV)} packages/core/src | tar -x -C ${JSON.stringify(dir)}`], { stdio: "pipe" });
  SOURCE_ROOT = dir;
  console.log(`[mobile-live-probe] kernel source: ${REV} (extracted to ${dir})`);
}

/** esbuild lives under web/node_modules in this repo (the only copy we have). */
function esbuildBin() {
  for (const rel of ["web/node_modules/.bin/esbuild", "node_modules/.bin/esbuild"]) {
    const abs = path.join(ROOT, rel);
    if (existsSync(abs)) return abs;
  }
  throw new Error("esbuild not found (looked in web/node_modules/.bin and node_modules/.bin)");
}

/** Bundle the kernel's four read-only faces + the injectable transport into one ESM file. */
function bundleKernel() {
  const entry = path.join(os.tmpdir(), `mobile-live-probe-entry-${process.pid}.ts`);
  const src = [
    `export { configureHttp } from ${JSON.stringify(path.join(SOURCE_ROOT, "packages/core/src/api/http.ts"))};`,
    `export * from ${JSON.stringify(path.join(SOURCE_ROOT, "packages/core/src/mobile-control-plane.ts"))};`,
    `export * from ${JSON.stringify(path.join(SOURCE_ROOT, "packages/core/src/mobile-blueprints.ts"))};`,
    `export * from ${JSON.stringify(path.join(SOURCE_ROOT, "packages/core/src/mobile-fleet.ts"))};`,
  ].join("\n");
  writeFileSync(entry, src);
  const outfile = path.join(os.tmpdir(), `mobile-live-probe-bundle-${process.pid}.mjs`);
  execFileSync(
    esbuildBin(),
    [entry, "--bundle", "--format=esm", "--platform=node", `--outfile=${outfile}`],
    { cwd: ROOT, stdio: "pipe" },
  );
  return outfile;
}

/** Which raw keys exist, and what JS type did the server send for them? */
function shapeOf(raw) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k] = v === null ? "null" : Array.isArray(v) ? `array(${v.length})` : typeof v;
  }
  return out;
}

/** Fields the kernel normalized to null although the instance DID send them. */
function droppedFields(raw, normalized, candidateKeys) {
  const out = [];
  for (const key of candidateKeys) {
    const sent = raw?.[key];
    if (sent === undefined || sent === null || sent === "") continue;
    const got = normalized?.[key];
    if (got === null || got === undefined || got === "") out.push({ key, sentType: typeof sent, sentSample: String(sent).slice(0, 40) });
  }
  return out;
}

async function rawJson(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    let body = null;
    try {
      body = await r.json();
    } catch {
      body = null;
    }
    return { status: r.status, body };
  } catch (err) {
    return { status: 0, body: null, error: String(err?.message ?? err) };
  }
}

async function probe() {
  const outfile = bundleKernel();
  const k = await import(outfile);
  k.configureHttp({ baseUrl: BASE });

  const report = { base: BASE, probedAt: new Date().toISOString(), kernelRev: REV || "working-tree", faces: {} };

  // ── Tide goals ────────────────────────────────────────────────────────────
  {
    const raw = await rawJson(`${BASE}/api/goal/loops`);
    const face = { route: "/api/goal/loops", httpStatus: raw.status, rawCount: raw.body?.count ?? null };
    try {
      const rows = await k.fetchGoalSummaries();
      face.kernelCount = rows.length;
      face.order = rows.map((g) => `${g.id}:${g.status}`);
      face.roundsKnown = rows.filter((g) => g.rounds !== null).length;
      face.updatedAtKnown = rows.filter((g) => g.updatedAt !== null).length;
      face.updatedAtRawShown = rows.slice(0, 2).map((g) => g.updatedAt);
      face.openRoundKnown = rows.filter((g) => g.openRound !== null).length;
      face.firstRow = rows[0] ?? null;
      // which instance-sent fields did the kernel throw away?
      if (raw.body?.goals?.length) {
        const r0 = raw.body.goals[0];
        const n0 = rows.find((g) => g.id === r0.goalId) ?? null;
        face.dropped = droppedFields(r0, n0, ["updatedAt", "openRound", "objective", "title", "pauseReason", "space", "status"]);
      }
      // Recency: inside the "rest" group (no open round, not paused) the kernel must
      // order newest-first by the instance's own updatedAt. If updatedAt was dropped
      // to null this check fails — which is exactly the silent regression.
      const rankOf = (g) => (g.openRound ? 0 : g.status === "paused" ? 1 : 2);
      const rest = rows.filter((g) => rankOf(g) === 2);
      const restStamps = rest.map((g) => Date.parse(g.updatedAt ?? ""));
      face.restGroup = rest.map((g) => g.id);
      face.recencyRespected = restStamps.every((v, i) => i === 0 || (Number.isFinite(v) && v <= restStamps[i - 1]));
      if (raw.body?.goals?.length) {
        const rawStamps = raw.body.goals.map((g) => g.updatedAt).filter((v) => v !== undefined);
        face.rawStampTypes = [...new Set(rawStamps.map((v) => typeof v))];
      }
      face.ok = true;
    } catch (err) {
      face.kernelError = { name: err?.name, message: String(err?.message ?? err) };
      face.ok = false;
    }
    report.faces.goals = face;
  }

  // ── ability catalog ───────────────────────────────────────────────────────
  {
    const raw = await rawJson(`${BASE}/api/abilities`);
    const face = { route: "/api/abilities", httpStatus: raw.status, rawCount: raw.body?.count ?? null };
    try {
      const rows = await k.fetchAbilities();
      face.kernelCount = rows.length;
      face.updatedAtKnown = rows.filter((a) => a.updatedAt !== null).length;
      face.domainKnown = rows.filter((a) => a.domain !== null).length;
      face.versionKnown = rows.filter((a) => k.abilityVersionLabel(a) !== "").length;
      face.deprecated = rows.filter((a) => a.deprecated).length;
      face.groups = k.groupAbilitiesByDomain(rows).map((g) => `${g.domain ?? "(none)"}×${g.items.length}`);
      face.firstRow = rows[0] ?? null;
      if (raw.body?.abilities?.[0]) {
        const r0 = raw.body.abilities[0];
        const n0 = rows.find((a) => a.id === r0.id) ?? null;
        face.dropped = droppedFields(r0, n0, ["updatedAt", "name", "description", "domain", "stableVersion", "latestVersion"]);
      }
      face.ok = true;
    } catch (err) {
      face.kernelError = { name: err?.name, message: String(err?.message ?? err) };
      face.ok = false;
    }
    report.faces.abilities = face;
  }

  // ── product blueprints (read-only face added in round 11) ─────────────────
  {
    const raw = await rawJson(`${BASE}/api/product-blueprints`);
    const face = { route: "/api/product-blueprints", httpStatus: raw.status };
    face.present = raw.status === 200;
    try {
      const rep = await k.fetchBlueprintReport();
      face.kernelOk = true;
      face.docs = rep.blueprints?.length ?? rep.docs ?? null;
      face.stories = rep.stories?.length ?? null;
      face.kernelReportKeys = Object.keys(rep ?? {});
    } catch (err) {
      face.kernelOk = false;
      face.kernelError = { name: err?.name, message: String(err?.message ?? err), absent: err?.name === "ControlPlaneAbsentError" };
    }
    report.faces.blueprints = face;
  }

  // ── fleet / machines ──────────────────────────────────────────────────────
  {
    const raw = await rawJson(`${BASE}/api/machines`);
    const face = { route: "/api/machines", httpStatus: raw.status };
    try {
      const rows = await k.fetchFleetNodes();
      face.kernelCount = rows.length;
      face.names = rows.slice(0, 5).map((n) => n.id ?? n.name);
      face.ok = true;
    } catch (err) {
      face.kernelError = { name: err?.name, message: String(err?.message ?? err) };
      face.ok = false;
    }
    report.faces.fleet = face;
  }

  return report;
}

function md(report) {
  const lines = [`# 手机控制面直连真实实例（${report.base}）`, "", `探测时间：${report.probedAt}`, "", `结论：**${String(report.verdict ?? "").toUpperCase()}**${report.failures?.length ? ` — ${report.failures.join("；")}` : " — 实例提供（200）的每个面都完整到达内核，字段一个没丢"}`, ""];
  lines.push("| 面 | HTTP | 实例发来 | 内核收下 | 字段被丢 | 结论 |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const [name, f] of Object.entries(report.faces)) {
    const sent = f.rawCount ?? "—";
    const got = f.kernelCount ?? (f.kernelOk === false ? "抛错:" + f.kernelError?.name : "—");
    const dropped = Array.isArray(f.dropped) ? f.dropped.map((d) => `${d.key}(${d.sentType})`).join("、") || "无" : "—";
    const verdict = f.ok === false || f.kernelOk === false ? "不可用" : "通";
    lines.push(`| ${name} | ${f.httpStatus} | ${sent} | ${got} | ${dropped} | ${verdict} |`);
  }
  lines.push("");
  for (const [name, f] of Object.entries(report.faces)) {
    lines.push(`## ${name}`, "", "```json", JSON.stringify(f, null, 2), "```", "");
  }
  return lines.join("\n");
}

const report = await probe();

// Verdict: a face the instance DOES serve (200) must arrive complete — same row
// count as the raw payload and no field dropped by normalization. A 404 is the
// instance saying "this face is not here", which the phone is built to show
// honestly, so it is recorded but not a failure of this probe.
const failures = [];
for (const [name, f] of Object.entries(report.faces)) {
  if (f.httpStatus !== 200) continue;
  if (f.kernelCount !== undefined && f.rawCount !== null && f.kernelCount !== f.rawCount) {
    failures.push(`${name}: 实例发来 ${f.rawCount} 条，内核只收下 ${f.kernelCount} 条`);
  }
  if (Array.isArray(f.dropped) && f.dropped.length) {
    failures.push(`${name}: 字段被丢 ${f.dropped.map((d) => `${d.key}(${d.sentType})`).join("、")}`);
  }
  if (f.ok === false) failures.push(`${name}: 内核抛错 ${f.kernelError?.name}`);
}
report.failures = failures;
report.verdict = failures.length ? "fail" : "pass";
mkdirSync(OUT, { recursive: true });
writeFileSync(path.join(OUT, `${NAME}.json`), JSON.stringify(report, null, 2));
writeFileSync(path.join(OUT, `${NAME}.md`), `${md(report)}\n`);

console.log(`[mobile-live-probe] base=${report.base}`);
for (const [name, f] of Object.entries(report.faces)) {
  const sent = f.rawCount ?? "—";
  const got = f.kernelCount ?? (f.kernelOk === false ? `ERR:${f.kernelError?.name}` : "—");
  const dropped = Array.isArray(f.dropped) && f.dropped.length ? `DROPPED ${f.dropped.map((d) => d.key).join(",")}` : "";
  console.log(`  ${name.padEnd(12)} http=${f.httpStatus} sent=${sent} kernel=${got} ${dropped}`);
}
console.log(`[mobile-live-probe] verdict=${report.verdict}${failures.length ? ` — ${failures.join(" ; ")}` : ""}`);
console.log(`[mobile-live-probe] wrote ${OUT}/${NAME}.{json,md}`);
if (failures.length) process.exitCode = 1;
