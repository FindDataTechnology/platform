#!/usr/bin/env node
// live-stage-repo-and-corpus 验收脚本（ls-acceptance）
// 串起五段：仓内卫生 / 无内网地址 / 坏版本名 / hall 无配置 / lint 正负例。
// 用法（仓根）：node openspec/changes/live-stage-repo-and-corpus/acceptance/live-stage-repo-and-corpus.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../../..");
const STAGE = path.join(REPO_ROOT, "live-stage");

// 内网地址段字面值：Tailscale CGNAT 段 100.64/10（与 check-repo-hygiene.mjs 同一条 RE；
// 不收 10.x / 192.168.x 这类会和版本号如 "10.13.0" 撞车的宽匹配）。
const PRIVATE_IP_LITERAL = /(?<![\d.])100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d/;
const TEXT_EXT = new Set([".mjs", ".js", ".json", ".html", ".md", ".ps1", ".bat", ".txt", ".yaml", ".yml", ".css"]);
const SKIP_DIRS = new Set([".git", "node_modules", "videos", "out", "cache", "chrome-profile"]);

function runNode(args, opts = {}) {
  return spawnSync(process.execPath, args, { cwd: REPO_ROOT, encoding: "utf8", timeout: 60000, ...opts });
}

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.isFile() && TEXT_EXT.has(path.extname(ent.name).toLowerCase())) out.push(p);
  }
  return out;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

function probePort(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: "127.0.0.1", port });
    const done = (v) => {
      sock.destroy();
      resolve(v);
    };
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
    sock.setTimeout(800, () => done(false));
  });
}

const results = [];
async function step(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail || "" });
  } catch (e) {
    results.push({ name, ok: false, detail: e && e.message ? e.message : String(e) });
  }
}

function must(cond, msg) {
  if (!cond) throw new Error(msg);
}

// 1) 仓内卫生：六层齐全、无体积物/运行态、无内网字面值（脚本自带三层判据）
await step("仓内卫生（check-repo-hygiene）", () => {
  const r = runNode(["live-stage/scripts/check-repo-hygiene.mjs"]);
  must(r.status === 0, `exit=${r.status}: ${(r.stdout || "") + (r.stderr || "")}`.slice(0, 400));
  must(/hygiene ok/.test(r.stdout || ""), "缺 hygiene ok 行");
  return (r.stdout || "").trim().split(/\r?\n/).pop();
});

// 2) 无内网地址：独立再扫一遍 live-stage/ 的文本文件
await step("无内网地址（独立扫描 live-stage/ 文本）", () => {
  const hits = [];
  for (const f of walk(STAGE)) {
    const lines = fs.readFileSync(f, "utf8").split(/\r?\n/);
    lines.forEach((line, i) => {
      if (PRIVATE_IP_LITERAL.test(line)) hits.push(`${path.relative(REPO_ROOT, f)}:${i + 1}`);
    });
  }
  must(hits.length === 0, `命中内网字面值：${hits.slice(0, 5).join(", ")}`);
  return "0 命中";
});

// 3) 坏版本名：active.json 指向不存在的版本 → 非零退出并列出实际可用版本名
await step("坏版本名（active.json → live.v99.json）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ls-acc-corpus-"));
  try {
    fs.mkdirSync(path.join(tmp, "corpora"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "corpora", "live.v1.json"), JSON.stringify({ version: "1.2.0", items: [] }));
    fs.writeFileSync(path.join(tmp, "active.json"), JSON.stringify({ live: "live.v99.json" }));
    const modUrl = pathToFileURL(path.join(STAGE, "server", "corpus-version.mjs")).href;
    const code = `
const m = await import(${JSON.stringify(modUrl)});
try {
  m.resolveActiveVersion("live", { contentRoot: process.argv[1] });
  console.log("UNEXPECTED_OK");
  process.exit(0);
} catch (e) {
  console.error(e.message);
  process.exit(3);
}
`;
    const r = runNode(["--input-type=module", "-e", code, tmp]);
    must(r.status === 3, `应非零退出（3），实际 exit=${r.status}: ${(r.stdout || "") + (r.stderr || "")}`.slice(0, 400));
    const err = r.stderr || "";
    must(err.includes("live.v99.json"), "错误信息未点名坏版本名 live.v99.json");
    must(err.includes("live.v1.json"), "错误信息未列出实际可用版本名 live.v1.json");
    return "exit=3，已列出 live.v1.json";
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 4) hall 无配置：HALL_BASE 与 hall-config.json 都没有 → 非零退出、点名缺哪项、不监听端口
await step("hall 无配置（HALL_BASE + hall-config.json 皆缺）", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ls-acc-hall-"));
  const port = await freePort();
  const env = { ...process.env, HALL_PORT: String(port), LIVE_STAGE_ROOT: tmp };
  delete env.HALL_BASE;
  try {
    const r = runNode(["live-stage/server/hall.mjs"], { env, timeout: 30000 });
    must(r.status !== 0, `应非零退出，实际 exit=${r.status}`);
    const out = `${r.stdout || ""}\n${r.stderr || ""}`;
    must(/HALL_BASE/.test(out), "错误信息未点名 HALL_BASE");
    must(/hall-config\.json/.test(out), "错误信息未点名 hall-config.json");
    must(!/hall server listening/.test(out), "不应进入监听");
    must((await probePort(port)) === false, `端口 ${port} 仍在监听`);
    return `exit=${r.status}，端口 ${port} 不可连`;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 5) 三段式 lint：现行语料正例（0 退出）+ 缺 cta 夹具负例（非零并点名）
await step("lint 正例（现行语料）", () => {
  const r = runNode(["live-stage/scripts/lint.mjs", "live"]);
  must(r.status === 0, `exit=${r.status}: ${(r.stdout || "") + (r.stderr || "")}`.slice(0, 400));
  must(/问题 0 条/.test(r.stdout || ""), "现行语料应问题 0 条");
  return "exit=0，问题 0 条";
});

await step("lint 负例（corpus-missing-cta.json）", () => {
  const r = runNode([
    "live-stage/scripts/lint.mjs",
    "live",
    "--corpus",
    "live-stage/test/fixtures/corpus-missing-cta.json",
  ]);
  must(r.status !== 0, `缺 cta 夹具应非零退出，实际 exit=${r.status}`);
  const out = `${r.stdout || ""}\n${r.stderr || ""}`;
  must(/fixture-missing-cta/.test(out), "未点名缺段条目 fixture-missing-cta");
  must(/缺 cta/.test(out), "未点名缺的是 cta");
  return "非零退出并点名 fixture-missing-cta 缺 cta";
});

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? "✓" : "✗"} ${r.name} — ${r.detail}`);
}
console.log(`\nlive-stage-repo-and-corpus acceptance: ${results.length - failed}/${results.length} 段通过`);
process.exit(failed ? 1 : 0);
