// 反例证门：干净命中 0；塞入任一私有路径族必须命中原名（域不得比名字窄）。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { findPrivateHits, PRIVATE_PATTERNS } from "./check-domains-no-private-paths.mjs";

const FILE = "web/public/domains.json";

function withTree(seed) {
  const dir = mkdtempSync(path.join(tmpdir(), "domains-gate-"));
  for (const [rel, content] of Object.entries(seed)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, JSON.stringify(content));
  }
  return dir;
}

function hitsFor(dir, files, text) {
  for (const rel of files) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  const out = [];
  for (const rel of files) {
    out.push(...findPrivateHits([rel], dir));
  }
  return out;
}

test("clean domains.json → no hits", () => {
  const dir = withTree({ [FILE]: { domains: ["erp", "finance"] }, "facet/web/public/domains.json": { domains: [] } });
  try {
    assert.deepEqual(findPrivateHits([FILE, "facet/web/public/domains.json"], dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fd-infra-deploy leak → red, named file", () => {
  const dir = withTree({ [FILE]: { path: "https://gitee.com/FindDataTechnology/fd-infra-deploy" } });
  try {
    const hits = findPrivateHits([FILE], dir);
    assert.ok(hits.some((h) => h.path === "fd-infra-deploy" && h.file === FILE), hits.map((h) => h.path).join(","));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("node name + mesh IP → red (independent of repo name)", () => {
  const dir = withTree({});
  try {
    const hits = hitsFor(dir, [FILE], "source: cheap-8 / 100.64.0.13");
    assert.ok(hits.some((h) => /^cheap-\d+$/.test(h.path)), hits.map((h) => h.path).join(","));
    assert.ok(hits.some((h) => /^100\.64\.\d+\.\d+$/.test(h.path)), hits.map((h) => h.path).join(","));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every declared family is exercised by a known string", () => {
  const samples = {
    "fd-infra-deploy": "in: fd-infra-deploy",
    "fd-craw-private": "in: fd-craw-private",
    gitee_url: "https://gitee.com/FindDataTechnology",
    node_name: "in: cheap-4",
    mesh_ip: "in: 100.64.0.3",
    paas_prefix: "in: paas/",
  };
  const dir = withTree({});
  try {
    for (const [name, text] of Object.entries(samples)) {
      const hits = hitsFor(dir, [FILE], text);
      assert.equal(hits.length, 1, `family "${name}" not matched: ${JSON.stringify(PRIVATE_PATTERNS)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});