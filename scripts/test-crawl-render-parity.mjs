// crawl-capability-portable render parity probe 测试
//
// 这些用例不依赖兄弟仓是否在当前检出旁边：fixture 里放三个真实形态的
// manifest + AppSet + 一个按 chart 语义渲染的 helm 桩，验证探针读取真实
// AppSet/helm 调用链并对漂移点名字段；另有一条「孤立检出/缺 helm」必须
// UNKNOWN exit 2 的负例，防止 CI 空心绿。
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = path.join(REPO_ROOT, "scripts", "probe-crawl-render-parity.mjs");
const SCHEDULER = path.join(REPO_ROOT, "deploy", "local", "scheduler.py");

const STUB_HELM = `#!/usr/bin/env node
const args = process.argv.slice(2);
const set = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--set-string" && i + 1 < args.length) {
    const kv = args[++i];
    const idx = kv.indexOf("=");
    if (idx > 0) set[kv.slice(0, idx)] = kv.slice(idx + 1);
  }
}
const norm = (v) => (v === undefined || v === "<no value>" ? "" : String(v));
const source = norm(set.source);
const site = norm(set.site) || "tencent";
const schedule = norm(set.schedule);
const parked = norm(set.parked) === "true" || norm(set.enabled) === "false";
if (!((schedule || parked) && site === "tencent")) process.exit(0);
const tz = norm(set.scheduleTz) || "Asia/Shanghai";
const limit = norm(set.limit) || "100";
const backoff = norm(set.backoffLimit) || "1";
const q = (s) => JSON.stringify(String(s));
const lines = [
  "apiVersion: batch/v1",
  "kind: CronJob",
  "metadata:",
  "  name: " + q("fd-industry-" + source.replaceAll("_", "-")),
  "  labels:",
  "    fd-industry/source: " + q(source),
  "spec:",
  "  schedule: " + q(schedule || "0 0 31 2 *"),
  "  timeZone: " + q(tz),
  "  suspend: " + (parked ? "true" : "false"),
  "  jobTemplate:",
  "    spec:",
  "      backoffLimit: " + Number(backoff),
  "      template:",
  "        spec:",
  "          containers:",
  "            - name: runner",
  "              args: [" + [q(source), q("--limit"), q(limit), q("--window-auto")].join(", ") + "]",
  "              env:",
];
if (Number(limit) >= 1000) {
  lines.push("                - name: FD_WRITER_MAX_ITEMS");
  lines.push("                  value: " + q(limit));
}
console.log(lines.join("\\n"));
`;

const APPSET = `apiVersion: argoproj.io/v1alpha1
kind: ApplicationSet
metadata:
  name: fd-industry-crawl
spec:
  template:
    spec:
      source:
        helm:
          parameters:
          - name: source
            value: '{{.name}}'
          - name: site
            value: '{{ default "" .site }}'
          - name: schedule
            value: '{{ default "" .schedule }}'
          - name: scheduleTz
            value: '{{ default "" .schedule_tz }}'
          - name: parked
            value: '{{ default "" .parked }}'
          - name: enabled
            value: '{{ default "" .enabled }}'
          - name: memoryLimit
            value: '{{ default "" .memory_limit }}'
          - name: cpuLimit
            value: '{{ default "" .cpu_limit }}'
          - name: backoffLimit
            value: '{{ default "" .backoff_limit }}'
          - name: limit
            value: '{{ default "" .limit }}'
          - name: namespace
            value: fd-industry
          - name: image
            value: example/fd-industry-runner:test
          - name: gitTokenSecret
            value: fd-industry-gitee-token
          - name: dbSecret
            value: fd-industry-db
          - name: egressSecret
            value: '{{ default "" .egress_secret }}'
        path: charts/fd-industry-cronjob
`;

const MANIFESTS = {
  "abs-sdmx": `version: "2"
name: abs-sdmx
schedule: "5 1 3 * *"
backoff_limit: 3
limit: 500
data_period: month
data_period_field: period
`,
  "carbon-monitor": `version: "2"
name: carbon-monitor
schedule: "37 4 * * *"
data_period: day
data_period_field: date
`,
  "chinabond-yield-curve": `version: "2"
name: chinabond-yield-curve
schedule: "20 13 * * 1-6"
schedule_tz: UTC
backoff_limit: 3
limit: 1200
data_period: day
data_period_field: date
`,
};

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "crawl-parity-"));
  const spiders = path.join(root, "fd-industry-data", "spiders");
  for (const [src, body] of Object.entries(MANIFESTS)) {
    fs.mkdirSync(path.join(spiders, src), { recursive: true });
    fs.writeFileSync(path.join(spiders, src, "manifest.yaml"), body);
  }
  const infra = path.join(root, "fd-infra-deploy");
  fs.mkdirSync(path.join(infra, "argocd", "industry-appset"), { recursive: true });
  fs.writeFileSync(path.join(infra, "argocd", "industry-appset", "applicationset.yaml"), APPSET);
  fs.mkdirSync(path.join(infra, "charts", "fd-industry-cronjob", "templates"), { recursive: true });
  fs.writeFileSync(path.join(infra, "charts", "fd-industry-cronjob", "Chart.yaml"), "apiVersion: v2\nname: fd-industry-cronjob\nversion: 0.1.0\n");
  fs.writeFileSync(path.join(infra, "charts", "fd-industry-cronjob", "templates", "cronjob.yaml"), "{{/* stub chart */}}\n");
  const helm = path.join(root, "helm-stub.mjs");
  fs.writeFileSync(helm, STUB_HELM, { mode: 0o755 });
  return { root, spiders, infra, helm };
}

function runProbe(root, helm, extra = []) {
  const r = spawnSync(
    process.execPath,
    [
      PROBE,
      "--root",
      root,
      "--helm-bin",
      helm,
      "--sources",
      "abs-sdmx,carbon-monitor,chinabond-yield-curve",
      ...extra,
    ],
    { encoding: "utf8" },
  );
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

test("three real-shaped sources parity green through AppSet + helm contract", () => {
  const fx = makeFixture();
  try {
    const r = runProbe(fx.root, fx.helm);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /render parity: 3 个真实源，0 处字段漂移/);
    assert.match(r.stdout, /watermarkField=manifest-only/);
    const j = JSON.parse(runProbe(fx.root, fx.helm, ["--json"]).stdout);
    assert.equal(j.drifts.length, 0);
    assert.equal(j.chartWatermarkField, false);
    const bySource = Object.fromEntries(j.results.map((x) => [x.source, x]));
    assert.equal(bySource["abs-sdmx"].cluster.limit, 500);
    assert.equal(bySource["abs-sdmx"].local.backoffLimit, 3);
    assert.equal(bySource["carbon-monitor"].local.limit, 100);
    assert.equal(bySource["carbon-monitor"].local.backoffLimit, 1);
    assert.equal(bySource["chinabond-yield-curve"].local.writerMaxItems, 1200);
    assert.equal(bySource["chinabond-yield-curve"].cluster.writerMaxItems, 1200);
    assert.equal(bySource["chinabond-yield-curve"].cluster.timeZone, "UTC");
  } finally {
    cleanup(fx.root);
  }
});

test("non-tencent site renders zero cluster resources and is caught as drift", () => {
  const fx = makeFixture();
  try {
    const p = path.join(fx.spiders, "abs-sdmx", "manifest.yaml");
    fs.appendFileSync(p, "site: cheap9\n");
    const r = runProbe(fx.root, fx.helm);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /DRIFT abs-sdmx\.cronjob: cluster="<missing>" local="rendered"/);
  } finally {
    cleanup(fx.root);
  }
});

test("AppSet dropping limit parameter is caught with source and field", () => {
  const fx = makeFixture();
  try {
    const appset = path.join(fx.infra, "argocd", "industry-appset", "applicationset.yaml");
    const text = fs.readFileSync(appset, "utf8");
    const dropped = text.replace(/ {10}- name: limit\n {12}value: '\{\{ default "" \.limit \}\}'\n/, "");
    assert.notEqual(dropped, text);
    fs.writeFileSync(appset, dropped);
    const r = runProbe(fx.root, fx.helm);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /DRIFT abs-sdmx\.limit: cluster=100 local=500/);
  } finally {
    cleanup(fx.root);
  }
});

test("appset schedule_tz drop is caught", () => {
  const fx = makeFixture();
  try {
    const appset = path.join(fx.infra, "argocd", "industry-appset", "applicationset.yaml");
    const text = fs.readFileSync(appset, "utf8");
    const dropped = text.replace(/ {10}- name: scheduleTz\n {12}value: '\{\{ default "" \.schedule_tz \}\}'\n/, "");
    assert.notEqual(dropped, text);
    fs.writeFileSync(appset, dropped);
    const r = runProbe(fx.root, fx.helm);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /DRIFT chinabond-yield-curve\.timeZone: cluster="Asia\/Shanghai" local="UTC"/);
  } finally {
    cleanup(fx.root);
  }
});

test("isolated checkout without sibling repos exits UNKNOWN 2 instead of fake green", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "crawl-parity-empty-"));
  try {
    const r = runProbe(empty, "helm-does-not-exist", ["--sources", "abs-sdmx"]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /UNKNOWN/);
  } finally {
    cleanup(empty);
  }
});

test("missing helm exits UNKNOWN 2 instead of fake green", () => {
  const fx = makeFixture();
  try {
    const r = runProbe(fx.root, path.join(fx.root, "no-such-helm"));
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /UNKNOWN helm 不可用/);
  } finally {
    cleanup(fx.root);
  }
});

test("local scheduler renders same manifest and cron due semantics", () => {
  const fx = makeFixture();
  try {
    const out = execFileSync("python3", [SCHEDULER, "--list", "--sources-dir", fx.spiders], {
      encoding: "utf8",
    });
    const plans = JSON.parse(out);
    assert.equal(plans.length, 3);
    const abs = plans.find((p) => p.source === "abs-sdmx");
    assert.deepEqual(abs.command, ["fd-runner", "abs-sdmx", "--limit", "500", "--window-auto"]);
    assert.equal(abs.enabled, true);
    const due = spawnSync(
      "python3",
      [
        SCHEDULER,
        "--once",
        "--dry-run",
        "--sources-dir",
        fx.spiders,
        "--state",
        path.join(fx.root, "state.json"),
        "--now",
        "2026-12-03T01:05:00+08:00",
      ],
      { encoding: "utf8" },
    );
    assert.equal(due.status, 0, due.stderr);
    assert.match(due.stdout, /DUE abs-sdmx fd-runner abs-sdmx --limit 500 --window-auto/);
    const notDue = spawnSync(
      "python3",
      [
        SCHEDULER,
        "--once",
        "--dry-run",
        "--sources-dir",
        fx.spiders,
        "--state",
        path.join(fx.root, "state.json"),
        "--now",
        "2026-12-03T01:06:00+08:00",
      ],
      { encoding: "utf8" },
    );
    assert.equal(notDue.status, 0, notDue.stderr);
    assert.doesNotMatch(notDue.stdout, /DUE abs-sdmx/);
  } finally {
    cleanup(fx.root);
  }
});