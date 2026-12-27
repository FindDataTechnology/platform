// lib/career-board.test.mjs —— career us-a-board-refresh 验收（两通道合并 + 空态）
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildCareerBoard,
  commitmentIsStale,
  commitmentVerdictKey,
  composeReport,
  extractRecords,
  publicReport,
} from "./career-board.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "career-board.mjs");
const NOW = "2026-12-27T12:00:00.000Z";

function tmpDir(t, prefix = "career-board-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
}

function writeFixture(dataDir) {
  writeFileSync(
    path.join(dataDir, "search.json"),
    JSON.stringify({
      fetched_at: "2026-12-20T08:00:00.000Z",
      jobs: [
        {
          jobName: "平台工程师",
          brandName: "甲公司",
          jobSalary: "20-30K",
          cityName: "深圳",
          securityId: "sec-1",
        },
        {
          jobName: "后端工程师",
          brandName: "乙公司",
          jobSalary: "未标",
          cityName: "深圳",
          securityId: "sec-2",
        },
      ],
    }),
  );
  writeFileSync(
    path.join(dataDir, "chats.json"),
    JSON.stringify([
      { name: "招聘者A", company: "甲公司", job: "平台工程师", lastFrom: "them", lastAt: "2026-12-21T09:00:00.000Z", lastMsg: "方便聊聊吗" },
      { name: "招聘者B", company: "乙公司", job: "后端工程师", lastFrom: "me", lastAt: "2026-12-18T09:00:00.000Z", lastMsg: "您好" },
    ]),
  );
  writeFileSync(
    path.join(dataDir, "applied.json"),
    JSON.stringify({
      applied: [{ company: "甲公司", job: "平台工程师", status: "已投", date: "2026-12-19" }],
    }),
  );
  writeFileSync(
    path.join(dataDir, "commitments.json"),
    JSON.stringify({
      commitments: [
        { id: "cm-1", deliver: "交付A", counterparty: "甲", state: "active", verdict: "pass", deadline: "2026-12-31" },
        { id: "cm-2", deliver: "交付B", counterparty: "乙", state: "active", verdict: "fail", deadline: "2026-12-31" },
        { id: "cm-3", deliver: "交付C", counterparty: "丙", verdict: "undecided", stale: true, deadline: "2026-12-31" },
        { id: "cm-4", deliver: "交付D", counterparty: "丁", state: "active", deadline: "2026-12-31" },
      ],
    }),
  );
}

function parseKpis(html) {
  const map = {};
  const re = /data-kpi="([^"]+)"[^>]*>([^<]*)</g;
  for (const match of html.matchAll(re)) map[match[1]] = match[2];
  return map;
}

function sectionOf(html, channel) {
  const re = new RegExp(`<section[^>]*data-channel="${channel}"[\\s\\S]*?</section>`);
  const m = html.match(re);
  assert.ok(m, `缺少 data-channel="${channel}" 的独立 section`);
  return m[0];
}

test("有数据：单文件 HTML，数字与 --json 逐项一致，两通道来源分开标注", (t) => {
  const dataDir = tmpDir(t, "career-board-data-");
  const outDir = tmpDir(t, "career-board-out-");
  const out = path.join(outDir, "dashboard.html");
  writeFixture(dataDir);

  const res = runCli(["refresh", "--data-dir", dataDir, "--out", out, "--json", "--now", NOW]);
  assert.equal(res.status, 0, `CLI 应成功：${res.stderr}`);
  const report = JSON.parse(res.stdout);

  assert.equal(report.schema, "career-board/v1");
  assert.equal(report.ok, true);
  assert.equal(report.empty, false);
  assert.equal(report.generatedAt, NOW);
  assert.equal(report.out, out);
  assert.deepEqual(report.channels.traditional.counts, { search: 2, chats: 2, applied: 1 });
  assert.deepEqual(report.channels.commitment.counts, {
    commitments: 4,
    pass: 1,
    fail: 1,
    undecided: 1,
    pending: 1,
    stale: 1,
  });
  assert.deepEqual(report.totals, { search: 2, chats: 2, applied: 1, commitments: 4, all: 9 });
  assert.equal(report.channels.traditional.channel, "traditional");
  assert.equal(report.channels.commitment.channel, "commitment");
  assert.match(report.channels.traditional.source, /boss search/);
  assert.match(report.channels.commitment.source, /承诺登记账/);
  // JSON 摘要不携带会话原文（隐私）
  assert.equal(JSON.stringify(report).includes("方便聊聊吗"), false);

  const html = readFileSync(out, "utf8");
  // 单文件：doctype + 内联样式；零外部资源引用
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<style>/);
  assert.equal(/<(?:link|script|img)[^>]+(?:src|href)\s*=\s*["']https?:/i.test(html), false);
  assert.equal(html.includes("http://") || html.includes("https://"), false);

  // KPI 与命令 JSON 的每个计数逐项一致
  const kpis = parseKpis(html);
  const expected = {
    "traditional.search": report.channels.traditional.counts.search,
    "traditional.chats": report.channels.traditional.counts.chats,
    "traditional.applied": report.channels.traditional.counts.applied,
    "commitment.commitments": report.channels.commitment.counts.commitments,
    "commitment.pass": report.channels.commitment.counts.pass,
    "commitment.fail": report.channels.commitment.counts.fail,
    "commitment.undecided": report.channels.commitment.counts.undecided,
    "commitment.pending": report.channels.commitment.counts.pending,
    "commitment.stale": report.channels.commitment.counts.stale,
    "total.all": report.totals.all,
  };
  assert.deepEqual(Object.keys(kpis).sort(), Object.keys(expected).sort());
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(kpis[key], String(value), `KPI ${key} 应与 JSON 计数一致`);
  }

  // 两通道分开落区并各自标注来源
  const traditional = sectionOf(html, "traditional");
  const commitment = sectionOf(html, "commitment");
  assert.match(traditional, /传统通道/);
  for (const source of ["boss search --json", "boss chat --json", "boss applied --json"]) {
    assert.ok(traditional.includes(source), `传统通道区应标注来源 ${source}`);
  }
  assert.ok(traditional.includes("平台工程师"));
  assert.ok(traditional.includes("招聘者A"));
  assert.equal(traditional.includes("交付A"), false, "承诺记录不得混入传统通道区");

  assert.match(commitment, /承诺通道/);
  assert.ok(commitment.includes("承诺登记账（commitments.json）"));
  for (const title of ["交付A", "交付B", "交付C", "交付D"]) {
    assert.ok(commitment.includes(title), `承诺通道区应显示 ${title}`);
  }
  assert.equal(commitment.includes("平台工程师"), false, "传统记录不得混入承诺通道区");

  // 注入数据可解析，且包含两通道计数
  const embeddedMatch = html.match(/<script id="career-board-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(embeddedMatch, "应内嵌 career-board-data JSON");
  const embedded = JSON.parse(embeddedMatch[1]);
  assert.deepEqual(embedded.totals, report.totals);
  assert.equal(embedded.channels.traditional.counts.search, 2);
  assert.equal(embedded.channels.commitment.counts.commitments, 4);
});

test("无数据：空态不造数，注明数据时间", (t) => {
  const dataDir = tmpDir(t, "career-board-empty-data-");
  const outDir = tmpDir(t, "career-board-empty-out-");
  const out = path.join(outDir, "empty.html");
  const now = "2026-12-27T12:34:56.000Z";

  const res = runCli(["refresh", "--data-dir", dataDir, "--out", out, "--json", "--now", now]);
  assert.equal(res.status, 0, `空态刷新应 exit 0：${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.equal(report.empty, true);
  assert.equal(report.generatedAt, now);
  assert.equal(report.dataTime, now);
  assert.equal(report.dataTimeSource, "refresh");
  assert.deepEqual(report.channels.traditional.counts, { search: 0, chats: 0, applied: 0 });
  assert.deepEqual(report.channels.commitment.counts, {
    commitments: 0,
    pass: 0,
    fail: 0,
    undecided: 0,
    pending: 0,
    stale: 0,
  });
  assert.deepEqual(report.totals, { search: 0, chats: 0, applied: 0, commitments: 0, all: 0 });
  for (const ds of [...report.channels.traditional.datasets, ...report.channels.commitment.datasets]) {
    assert.equal(ds.status, "missing");
    assert.equal(ds.count, 0);
  }

  const html = readFileSync(out, "utf8");
  assert.match(html, /data-empty-state="true"/);
  assert.match(html, /暂无本地数据/);
  assert.ok(html.includes(now), "空态页面必须注明数据时间（本次刷新时间）");
  assert.match(html, /data-role="data-time"[^>]*data-time-source="refresh"/);
  for (const [key, value] of Object.entries(parseKpis(html))) {
    assert.equal(value, "0", `空态 KPI ${key} 必须为 0，不得造数`);
  }
  assert.equal(html.includes("平台工程师"), false);
});

test("纯组合：兼容包装形状与单条记录，承诺裁决/陈旧归一", () => {
  const report = composeReport({
    dataDir: "/tmp/x",
    generatedAt: NOW,
    payloads: {
      search: { file: "search.json", status: "ok", raw: { jobName: "单条岗位", brandName: "丙公司" } },
      chats: { file: "conversations.json", status: "ok", raw: { conversations: [] } },
      applied: { file: "applied.json", status: "missing", raw: null },
      commitments: {
        file: "commitments.json",
        status: "ok",
        raw: {
          commitments: [
            { id: "c1", deliver: ["交付1", "交付2"], verdictState: "passed", stale: false },
            { id: "c2", deliver: "交付3", verdict: { state: "rejected" } },
            { id: "c3", deliver: "交付4", verdict: "undetermined" },
            { id: "c4", deliver: "交付5", state: "stale", verdict: "pass" },
          ],
        },
      },
    },
  });
  assert.deepEqual(report.channels.traditional.counts, { search: 1, chats: 0, applied: 0 });
  assert.deepEqual(report.channels.commitment.counts, {
    commitments: 4,
    pass: 2,
    fail: 1,
    undecided: 1,
    pending: 0,
    stale: 1,
  });
  assert.equal(report.channels.commitment.records[0].title, "交付1 / 交付2");
  assert.equal(report.channels.commitment.records[1].verdict, "fail");
  assert.equal(report.channels.commitment.records[2].verdict, "undecided");
  assert.equal(report.channels.commitment.records[3].stale, true);
  const pub = publicReport(report);
  assert.equal("records" in pub.channels.traditional, false);
  assert.equal("records" in pub.channels.commitment, false);
  assert.equal(commitmentVerdictKey({ state: "active" }), "pending");
  assert.equal(commitmentIsStale({ state: "stale" }), true);
  assert.equal(commitmentIsStale({ verdict: "pass" }), false);
});

test("HTML 转义：记录里的标签不会注入页面或内嵌 JSON", () => {
  const built = buildCareerBoard({
    dataDir: "/tmp/x",
    now: NOW,
    payloads: {
      search: {
        file: "search.json",
        status: "ok",
        raw: [{ jobName: "</script><img src=x onerror=alert(1)>", brandName: "<b>公司</b>" }],
      },
      chats: { file: "chats.json", status: "missing", raw: null },
      applied: { file: "applied.json", status: "missing", raw: null },
      commitments: { file: "commitments.json", status: "ok", raw: [] },
    },
  });
  const html = built.html;
  assert.equal(html.includes("<img src=x onerror=alert(1)>"), false);
  assert.ok(html.includes("&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;"));
  const embeddedMatch = html.match(/<script id="career-board-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(embeddedMatch);
  assert.equal(embeddedMatch[1].includes("</script>"), false);
  assert.equal(JSON.parse(embeddedMatch[1]).channels.traditional.records.search[0].title, "</script><img src=x onerror=alert(1)>");
});

test("坏数据 fail-closed：坏 JSON / 未知形状 / 非法 --now 均 exit 2", (t) => {
  const dataDir = tmpDir(t, "career-board-bad-");
  const out = path.join(tmpDir(t, "career-board-bad-out-"), "x.html");

  writeFileSync(path.join(dataDir, "search.json"), "{not-json");
  const badJson = runCli(["refresh", "--data-dir", dataDir, "--out", out, "--json", "--now", NOW]);
  assert.equal(badJson.status, 2);
  const err1 = JSON.parse(badJson.stderr);
  assert.equal(err1.ok, false);
  assert.equal(err1.error.code, "CAREER_BOARD_DATA_INVALID");
  assert.equal(err1.error.file, "search.json");

  writeFileSync(path.join(dataDir, "search.json"), JSON.stringify({ unexpected: "shape" }));
  const badShape = runCli(["refresh", "--data-dir", dataDir, "--out", out, "--json", "--now", NOW]);
  assert.equal(badShape.status, 2);
  assert.equal(JSON.parse(badShape.stderr).error.code, "CAREER_BOARD_DATA_INVALID");

  const badNow = runCli(["refresh", "--data-dir", dataDir, "--out", out, "--json", "--now", "not-a-date"]);
  assert.equal(badNow.status, 2);
  assert.equal(JSON.parse(badNow.stderr).error.code, "CAREER_BOARD_BAD_NOW");

  const badCmd = runCli(["frobnicate"]);
  assert.equal(badCmd.status, 2);
});

test("extractRecords 支持 data 包装与空对象", () => {
  assert.deepEqual(extractRecords({ data: [{ a: 1 }] }, "search").rows, [{ a: 1 }]);
  assert.deepEqual(extractRecords({}, "commitments").rows, []);
  assert.deepEqual(extractRecords(null, "chats").rows, []);
  assert.throws(() => extractRecords({ weird: 1 }, "search"), /可识别的记录列表/);
});

test("CLI 非 --json 输出人读摘要且退出 0", (t) => {
  const dataDir = tmpDir(t, "career-board-text-");
  const out = path.join(tmpDir(t, "career-board-text-out-"), "board.html");
  writeFixture(dataDir);
  const res = runCli(["refresh", "--data-dir", dataDir, "--out", out, "--now", NOW]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /传统通道: 搜索 2 · 会话 2 · 投递 1/);
  assert.match(res.stdout, /承诺通道: 承诺 4/);
  assert.match(readFileSync(out, "utf8"), /data-channel="commitment"/);
});