// 待补回流：补一条 → lint → pregen → active.json minor+1；旧版本文件保留，回滚只改一行。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";


function bumpMinor(ver) {
  const m = String(ver || "1.0.0").match(/^(\d+)\.(\d+)\.(\d+)$/);
  return m ? `${m[1]}.${Number(m[2]) + 1}.${m[3]}` : "1.1.0";
}

export function promote({ no, id, body, scene = "live" } = {}) {
  const ROOT = process.env.LIVE_CONTENT || "D:/live-stage/content";
  const FOLLOWUPS = process.env.LIVE_FOLLOWUPS || "D:/live-stage/followups.jsonl";
  const STAGE = process.env.LIVE_STAGE_ROOT || "D:/live-stage";
  const lines = fs.readFileSync(FOLLOWUPS, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const item = lines.find((x) => Number(x.no) === Number(no));
  if (!item) throw new Error("followup_no_not_found: " + no);
  if (!body || !String(body).trim()) throw new Error("body_required");
  const activePath = path.join(ROOT, "active.json");
  const active = JSON.parse(fs.readFileSync(activePath, "utf8"));
  const file = active[scene] || active.live;
  const corpusPath = path.join(ROOT, "corpora", file);
  const corpus = JSON.parse(fs.readFileSync(corpusPath, "utf8"));
  const nextVer = bumpMinor(corpus.version);
  const nextFile = file.replace(/\.v\d+(\.\d+)*\.json$/, "") + `-v${nextVer}.json`;
  const entry = {
    id: id || ("followup-" + no),
    match: { k: [String(item.text || "").slice(0, 20)], ent: [id || ("followup-" + no)] },
    body: String(body).trim(),
    cat: "fallback",
    tier: "core",
  };
  const next = { ...corpus, version: nextVer, items: [...corpus.items, entry] };
  fs.writeFileSync(path.join(ROOT, "corpora", nextFile), JSON.stringify(next, null, 2) + "\n", "utf8");
  active[scene] = nextFile;
  fs.writeFileSync(activePath, JSON.stringify(active, null, 2) + "\n", "utf8");
  const lint = spawnSync("node", [path.join(STAGE, "lint.mjs"), scene], { encoding: "utf8", cwd: STAGE });
  const pregen = spawnSync("node", [path.join(STAGE, "pregen.mjs")], { encoding: "utf8", cwd: STAGE });
  if (pregen.status !== 0 && /ERR_MODULE_NOT_FOUND.*msedge-tts/.test((pregen.stderr || ""))) return { ok: lint.status === 0, version: nextVer, file: nextFile, lint: ((lint.stdout || "") + (lint.stderr || "")).trim(), pregen: "skipped_no_msedge_tts_in_ci" };
  return { ok: lint.status === 0, version: nextVer, file: nextFile, lint: ((lint.stdout || "") + (lint.stderr || "")).trim(), pregen: ((pregen.stdout || "") + (pregen.stderr || "")).trim() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, "").split("="); return [k, v.join("=")]; }));
  console.log(JSON.stringify(promote({ no: args.no, id: args.id, body: args.body, scene: args.scene || "live" }), null, 2));
}
