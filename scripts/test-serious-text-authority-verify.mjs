#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// serious-text 故事 us-st-authority-verify 场景判据（change: serious-text-authority-verify-evidence）。
// 真跑：加载兄弟仓 fd-legal-search-mcp 的 fd_legal_search_mcp/tools_authority.py，
// 经 register() 注册的 authority_verify 工具以离线假 law_db / guide_cases 源执行，
// 对返回体逐条断言验收场景（不触网、不连库、不猜测）。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-serious-text-authority-verify.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const assert = (cond, msg) => { if (!cond) fail(msg); };

function legalRepo() {
  const reposRoot = process.env.FD_REPOS_ROOT || path.join(os.homedir(), "finddata");
  const candidates = [
    process.env.FD_LEGAL_SEARCH_MCP_ROOT,
    path.join(reposRoot, "fd-legal-search-mcp"),
    path.join(ROOT, "..", "fd-legal-search-mcp"),
    path.join(ROOT, "..", "..", "fd-legal-search-mcp"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(path.join(c, "fd_legal_search_mcp", "tools_authority.py"))) return path.resolve(c);
  }
  fail(`未找到兄弟仓 fd-legal-search-mcp（可设 FD_LEGAL_SEARCH_MCP_ROOT；尝试过：${candidates.join(", ")}）`);
}

function runProbe(repo) {
  const probe = path.join(ROOT, "scripts", "authority-verify-probe.py");
  const pythons = [
    process.env.FD_LEGAL_PYTHON,
    "/opt/homebrew/bin/python3.12",
    "/opt/homebrew/bin/python3",
    "python3.12",
    "python3",
    "/usr/local/bin/python3",
    "/usr/bin/python3",
  ].filter(Boolean);
  const errors = [];
  const tried = new Set();
  for (const py of pythons) {
    if (tried.has(py)) continue;
    tried.add(py);
    const out = spawnSync(py, ["-B", probe, repo, scenario], {
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    if (out.error || out.status !== 0) {
      errors.push(`${py}: ${(out.stderr || out.error?.message || out.stdout || "").trim().slice(0, 300)}`);
      continue;
    }
    try {
      const lines = String(out.stdout ?? "").trim().split("\n").filter(Boolean);
      return JSON.parse(lines[lines.length - 1]);
    } catch {
      errors.push(`${py}: 非 JSON 输出 ${String(out.stdout ?? "").slice(0, 200)}`);
    }
  }
  fail(`无法运行 authority_verify 探针（${errors.join(" | ")}）`);
}

function byCitation(result, citation) {
  const item = (result.citations ?? []).find((c) => c?.citation === citation);
  assert(Boolean(item), `返回的 citations 缺少「${citation}」：${JSON.stringify((result.citations ?? []).map((c) => c.citation))}`);
  return item;
}

function assertProvenance(item, expected, label) {
  const p = item.provenance;
  assert(p && typeof p === "object", `${label} 缺少 provenance`);
  assert(Object.keys(p).sort().join(",") === "as_of,source,stable_id",
    `${label} provenance 应恰含 source/stable_id/as_of，实为 ${JSON.stringify(p)}`);
  for (const [k, v] of Object.entries(expected)) {
    assert(p[k] === v, `${label} provenance.${k} 应为 ${v}，实为 ${p[k]}`);
  }
}

function assertSummary(result, expected) {
  const s = result.summary;
  assert(s && typeof s === "object", "响应缺少 summary");
  for (const [k, v] of Object.entries(expected)) {
    assert(s[k] === v, `summary.${k} 应为 ${v}，实为 ${s[k]}`);
  }
}

const CHECKS = {
  // ── acc-st-auth-1：有效法条 ok + 条号定位不到 warn + 已废止/不再参照 fail，命中项带 provenance ──
  "us-st-authority-verify.acc-st-auth-1": () => {
    const repo = legalRepo();
    const payload = runProbe(repo);
    assert(payload.tool === "authority_verify", `探针调用的工具应为 authority_verify，实为 ${payload.tool}`);
    const result = payload.result;
    assert(Array.isArray(result.citations) && result.citations.length === 4,
      `应逐条返回 4 个引证，实为 ${result.citations?.length}`);

    const ok = byCitation(result, "《中华人民共和国民法典》第五百七十七条");
    assert(ok.verdict === "ok" && ok.found === true && ok.status === "有效",
      `民法典第五百七十七条应判 ok/有效，实为 verdict=${ok.verdict} found=${ok.found} status=${ok.status}`);
    assertProvenance(ok, { source: "law_db.laws", stable_id: "69695", as_of: "2026-09-09" }, "民法典第五百七十七条");

    const warn = byCitation(result, "《中华人民共和国民法典》第九百九十九条");
    assert(warn.verdict === "warn" && warn.found === true,
      `条号在正文定位不到应判 warn，实为 verdict=${warn.verdict} found=${warn.found}`);
    assert(String(warn.note ?? "").includes("条号"), `warn 条目说明应指出条号未定位：${warn.note}`);
    assertProvenance(warn, { source: "law_db.laws", stable_id: "69695", as_of: "2026-09-09" }, "民法典第九百九十九条");

    const repealed = byCitation(result, "《旧条例》第一条");
    assert(repealed.verdict === "fail" && repealed.found === true,
      `已废止法规应判 fail，实为 verdict=${repealed.verdict} found=${repealed.found}`);
    assert(String(repealed.note ?? "").includes("废止"), `已废止条目说明应指出废止：${repealed.note}`);
    assertProvenance(repealed, { source: "law_db.laws", stable_id: "2", as_of: "2026-09-09" }, "旧条例第一条");

    const guide = byCitation(result, "指导案例5号");
    assert(guide.verdict === "fail" && guide.found === true,
      `不再参照指导案例应判 fail，实为 verdict=${guide.verdict} found=${guide.found}`);
    assert(String(guide.note ?? "").includes("不再参照"), `指导案例条目说明应指出不再参照：${guide.note}`);
    assertProvenance(guide, { source: "law_db.guide_cases", stable_id: "1002", as_of: "2011-03-20" }, "指导案例5号");

    assertSummary(result, { total: 4, ok: 1, warn: 1, fail: 2, unverified: 0 });
    return `民法典577 ok / 民法典999 warn（条号未定位）/ 旧条例 fail / 指导案例5号 fail，命中项 provenance 三件齐全，summary 1/1/2/0`;
  },

  // ── acc-st-auth-2：库中无源（未知法规/未知指导案例/普通案号）判 unverified 附说明，summary 计数齐全 ──
  "us-st-authority-verify.acc-st-auth-2": () => {
    const repo = legalRepo();
    const payload = runProbe(repo);
    assert(payload.tool === "authority_verify", `探针调用的工具应为 authority_verify，实为 ${payload.tool}`);
    const result = payload.result;
    assert(Array.isArray(result.citations) && result.citations.length === 3,
      `应逐条返回 3 个引证，实为 ${result.citations?.length}`);

    const expectations = [
      ["《不存在的法》第一条", "law_db.laws"],
      ["指导案例99号", "law_db.guide_cases"],
      ["（2021）京01民终9号", "普通裁判文书案号"],
    ];
    for (const [citation, needle] of expectations) {
      const item = byCitation(result, citation);
      assert(item.verdict === "unverified" && item.found === false,
        `「${citation}」应判 unverified/found=false，实为 verdict=${item.verdict} found=${item.found}`);
      assert(!("provenance" in item), `「${citation}」未命中不应带 provenance`);
      const note = String(item.note ?? "");
      assert(note.length > 0 && note.includes(needle), `「${citation}」应附说明（含「${needle}」），实为：${note}`);
    }

    assertSummary(result, { total: 3, ok: 0, warn: 0, fail: 0, unverified: 3 });
    return `未知法规/无源指导案例/普通案号均判 unverified 并附说明、不猜测状态，summary 0/0/0/3`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);