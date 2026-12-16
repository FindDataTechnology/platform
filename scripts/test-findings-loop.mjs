// findings-loop 判据（add-findings-capture-loop 1.1）。
// 分级表、默认级、分类关键词、指纹归一去重、上限截断、开放集过滤，
// 以及负向对照（pass 判词不产 finding / 已消费不进开放集 / 无 IO 依赖）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  MAX_FINDINGS,
  normalizeFindingText,
  fingerprintFinding,
  classifyFinding,
  captureFindings,
  openFindings,
} from "./lib/findings-loop.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

test("前缀分级覆盖真实判词形态（BLOCK*/MUST* → blocker，SHOULD FIX* → should-fix，NIT* → nit）", () => {
  assert.equal(classifyFinding("BLOCK1 无CI: git ls-remote ... 空", { source: "review" }).severity, "blocker");
  assert.equal(classifyFinding("MUST1 验证链未到真判定环", { source: "review" }).severity, "blocker");
  assert.equal(classifyFinding("SHOULD FIX 补负例", { source: "review" }).severity, "should-fix");
  assert.equal(classifyFinding("NIT 文案", { source: "review" }).severity, "nit");
});

test("前缀匹配大小写不敏感，且覆盖同族前缀", () => {
  assert.equal(classifyFinding("block 缺证据", { source: "review" }).severity, "blocker");
  assert.equal(classifyFinding("Blocker: 阻塞", { source: "review" }).severity, "blocker");
  assert.equal(classifyFinding("FATAL crash", { source: "review" }).severity, "blocker");
  assert.equal(classifyFinding("should fix 补测试", { source: "review" }).severity, "should-fix");
  assert.equal(classifyFinding("SHOULD 修一下", { source: "review" }).severity, "should-fix");
  assert.equal(classifyFinding("MAJOR 偏差", { source: "review" }).severity, "should-fix");
  assert.equal(classifyFinding("minor 小问题", { source: "review" }).severity, "nit");
  assert.equal(classifyFinding("NOTE 备注", { source: "review" }).severity, "nit");
});

test("无前缀按来源给默认级：gate → blocker，review/escalation → should-fix", () => {
  assert.equal(classifyFinding("acceptance failed without prefix", { source: "gate" }).severity, "blocker");
  assert.equal(classifyFinding("plain review remark", { source: "review" }).severity, "should-fix");
  assert.equal(classifyFinding("plain escalation remark", { source: "escalation" }).severity, "should-fix");
});

test("关键词归类覆盖六类，优先级按 ci → spec → gate → scope → runtime → process", () => {
  assert.equal(classifyFinding("MUST1 gh run list 为空", { source: "review" }).category, "ci");
  assert.equal(classifyFinding("BLOCK1 无CI", { source: "review" }).category, "ci");
  assert.equal(classifyFinding("MUST1 openspec delta 缺 scenario", { source: "review" }).category, "spec");
  assert.equal(classifyFinding("SHOULD FIX 补负例 gate acceptance", { source: "review" }).category, "gate");
  assert.equal(classifyFinding("NIT 改了白名单外文件 whitelist", { source: "review" }).category, "scope");
  assert.equal(classifyFinding("MUST1 harness session timeout", { source: "review" }).category, "runtime");
  assert.equal(classifyFinding("NIT 命名对齐", { source: "review" }).category, "process");
});

test("指纹对 sha/时间戳/绝对路径归一并可重复计算", () => {
  const a = "MUST1 验证链未到真判定环: gh run list --commit 9429029965 at 1797138727859 /Users/alice/paas/x.mjs"; // absolute-ok: fixture exercising the path normalizer, never resolved
  const b = "MUST1 验证链未到真判定环: gh run list --commit abcdef1234 at 1797138727000 /home/bob/paas/y.mjs"; // absolute-ok: fixture, second shape
  assert.equal(normalizeFindingText(a), normalizeFindingText(b));
  assert.equal(fingerprintFinding({ changeId: "c1", text: a }), fingerprintFinding({ changeId: "c1", text: b }));
  const fp = fingerprintFinding({ changeId: "c1", text: a });
  assert.match(fp, /^[0-9a-f]{12}$/, "指纹为 12 位小写 hex");
  assert.equal(classifyFinding(a, { source: "review", changeId: "c1" }).fingerprint, fp);
  assert.notEqual(fingerprintFinding({ changeId: "c2", text: a }), fp, "同文本不同 change 指纹必须不同");
  assert.ok(!normalizeFindingText(a).includes("/Users/"), "绝对路径不得留在归一化文本里");
});

test("captureFindings 对同 change 的易变 token 重述去重为一条", () => {
  const findings = captureFindings({
    changeId: "add-human-tide-board",
    reviews: [
      {
        verdict: "block",
        at: 100,
        reasons: [
          "MUST1 验证链未到真判定环: gh run list --commit 9429029965 at 1797138727859",
        ],
      },
      {
        verdict: "block",
        at: 200,
        reasons: [
          "MUST1 验证链未到真判定环: gh run list --commit abcdef1234 at 1797138727000",
        ],
      },
    ],
  });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "blocker");
  assert.equal(findings[0].changeId, "add-human-tide-board");
  assert.equal(findings[0].source, "review");
  assert.equal(findings[0].at, 200, "去重保留较新一条的时间");
});

test("captureFindings 汇总 review/gate/escalation 三类来源，并解析 JSON 字符串 reasons", () => {
  const findings = captureFindings({
    changeId: "c1",
    reviews: [
      {
        verdict: "block",
        at: 10,
        reasons: JSON.stringify(["BLOCK1 无CI", "NIT 文案"]),
      },
    ],
    gateFailures: [
      { name: "acceptance", detail: "node --test failed with exit code 1", status: "fail", at: 20 },
      { name: "lint", detail: "already green", status: "pass", at: 30 },
    ],
    escalations: [{ reason: "timeout waiting for harness", verdict: "escalated", at: 15 }],
  });
  assert.deepEqual(findings.map((f) => f.at), [20, 15, 10, 10], "按 at 降序");
  const bySource = (s) => findings.filter((f) => f.source === s);
  assert.equal(bySource("review").length, 2);
  assert.equal(bySource("gate").length, 1);
  assert.equal(bySource("escalation").length, 1);
  for (const f of findings) {
    assert.ok(["blocker", "should-fix", "nit"].includes(f.severity));
    assert.match(f.fingerprint, /^[0-9a-f]{12}$/);
    assert.equal(f.changeId, "c1");
    assert.equal(typeof f.text, "string");
    assert.ok(f.text.length > 0);
  }
  assert.equal(bySource("gate")[0].severity, "blocker", "gate 失败检查无前缀默认 blocker");
  assert.equal(bySource("escalation")[0].severity, "should-fix", "escalation 无前缀默认 should-fix");
  assert.match(bySource("gate")[0].text, /acceptance: .*exit code/);
});

test("负向对照：只有 pass 判词与 pass gate 检查的 change 不产 finding", () => {
  const findings = captureFindings({
    changeId: "c-pass",
    reviews: [
      { verdict: "pass", at: 1, reasons: ["all good"] },
      { verdict: "pass", at: 2, reasons: [] },
    ],
    gateFailures: [{ name: "unit", detail: "ok", status: "pass", at: 3 }],
    escalations: [],
  });
  assert.deepEqual(findings, []);
});

test("超过上限截断保留最新 20 条且保持 at 降序", () => {
  const reviews = Array.from({ length: 25 }, (_, i) => ({
    verdict: "block",
    at: i,
    reasons: [`SHOULD FIX 缺口编号 ${i}`],
  }));
  const findings = captureFindings({ changeId: "c-many", reviews });
  assert.equal(MAX_FINDINGS, 20);
  assert.equal(findings.length, 20);
  assert.deepEqual(
    findings.map((f) => f.at),
    Array.from({ length: 20 }, (_, i) => 24 - i),
    "保留最新的 20 条（at=24..5）",
  );
});

test("负向对照：已消费指纹不进开放集，未消费的仍在", () => {
  const inbox = [
    { fingerprint: "abc123", severity: "blocker", at: 10 },
    { fingerprint: "def456", severity: "nit", at: 20 },
  ];
  const open = openFindings({ inbox, consumed: ["abc123"] });
  assert.equal(open.some((f) => f.fingerprint === "abc123"), false);
  assert.equal(open.some((f) => f.fingerprint === "def456"), true);
});

test("openFindings 按 blocker→should-fix→nit、同级 at 降序排序，并兼容事件形状输入", () => {
  const inbox = [
    {
      wave_id: "drive",
      kind: "drive.improvement_findings",
      detail: {
        changeId: "c1",
        findings: [
          { fingerprint: "nit1", severity: "nit", at: 99 },
          { fingerprint: "should1", severity: "should-fix", at: 50 },
          { fingerprint: "block1", severity: "blocker", at: 10 },
          { fingerprint: "block2", severity: "blocker", at: 30 },
        ],
      },
    },
  ];
  const consumed = [
    { kind: "drive.findings_consumed", detail: { fingerprint: "should1" } },
  ];
  const open = openFindings({ inbox, consumed });
  assert.deepEqual(open.map((f) => f.fingerprint), ["block2", "block1", "nit1"]);
});

test("openFindings 对重复指纹去重且最多返回 20 条", () => {
  const inbox = [
    ...Array.from({ length: 25 }, (_, i) => ({ fingerprint: `fp${String(i).padStart(2, "0")}`, severity: "should-fix", at: i })),
    { fingerprint: "fp24", severity: "should-fix", at: 100 },
  ];
  const open = openFindings({ inbox, consumed: [] });
  assert.equal(open.length, 20);
  assert.equal(open[0].fingerprint, "fp24");
  assert.equal(new Set(open.map((f) => f.fingerprint)).size, 20);
});

test("findings-loop 模块纯函数：不引入 sqlite/fs 等 IO 依赖", () => {
  const src = readFileSync(path.join(HERE, "lib", "findings-loop.mjs"), "utf8");
  assert.equal(/from\s+["']node:fs/.test(src), false, "不得 import node:fs");
  assert.equal(/better-sqlite|node:sqlite|sqlite3/.test(src), false, "不得依赖 sqlite");
  assert.equal(/node:http|node:net|fetch\(/.test(src), false, "不得有网络 IO");
});