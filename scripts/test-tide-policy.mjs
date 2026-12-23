#!/usr/bin/env node
// ── test-tide-policy: tide-policy/v1 默认值/分层/profile/覆盖白名单/policySha ──
// ACCEPTANCE: node --test scripts/test-tide-policy.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  POLICY_SCHEMA,
  DEFAULT_POLICY,
  CHANGE_OVERRIDE_KEYS,
  loadEffectivePolicy,
  policyShaOf,
} from "../lib/tide-policy.js";

function tmpRoot() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-policy-"));
  const home = path.join(dir, "home");
  const repo = path.join(dir, "repo");
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  return { dir, home, repo, env: { FACET_HOME: path.join(home, ".facet") } };
}

function writePolicy(file, obj) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`);
}

test("tide-policy：无配置文件时返回内置默认且 sha 稳定", () => {
  const { dir, repo, env } = tmpRoot();
  try {
    const res = loadEffectivePolicy({ repoDir: repo, env });
    assert.equal(res.schema, POLICY_SCHEMA);
    assert.deepEqual(res.config, JSON.parse(JSON.stringify(DEFAULT_POLICY)));
    assert.equal(res.policySha, policyShaOf(DEFAULT_POLICY));
    assert.equal(res.policySha.length, 12);
    assert.equal(res.profile, null);
    assert.deepEqual(res.warnings, []);
    const again = loadEffectivePolicy({ repoDir: repo, env });
    assert.equal(again.policySha, res.policySha, "同配置同 sha");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tide-policy：全局 < 仓库 < profile < change 白名单覆盖", () => {
  const { dir, repo, env } = tmpRoot();
  try {
    writePolicy(path.join(env.FACET_HOME, "tide-policy.json"), {
      version: 1,
      batch: { maxConcurrentCardsPerChange: 2, maxCardsTotal: 6, maxAgeHours: 24 },
    });
    writePolicy(path.join(repo, ".tide", "policy.json"), {
      version: 1,
      profile: "ui",
      batch: { maxConcurrentCardsPerChange: 4 },
      profiles: {
        ui: { batch: { maxConcurrentCardsPerChange: 2 }, mergeQueue: { mode: "per-change" } },
        migration: { batch: { maxCardsTotal: 16, maxAgeHours: 96 } },
      },
    });
    const res = loadEffectivePolicy({ repoDir: repo, env });
    assert.equal(res.profile, "ui", "仓库文件里的 profile 自动选中");
    assert.equal(res.config.batch.maxConcurrentCardsPerChange, 2, "profile 覆盖仓库");
    assert.equal(res.config.batch.maxCardsTotal, 6, "仓库没改的字段继承全局");
    assert.equal(res.config.batch.maxAgeHours, 24, "全局覆盖默认");
    assert.equal(res.config.mergeQueue.mode, "per-change", "profile 可改 mergeQueue");
    assert.equal(res.config.mergeQueue.trainBatchSize, 3, "未覆盖字段回默认");

    // 显式 profile 优先于仓库选择器；profiles 不进入生效配置
    const mig = loadEffectivePolicy({ repoDir: repo, env, profile: "migration" });
    assert.equal(mig.profile, "migration");
    assert.equal(mig.config.batch.maxCardsTotal, 16);
    assert.equal(mig.config.batch.maxConcurrentCardsPerChange, 4, "仓库层仍生效（migration 未覆盖该字段）");
    assert.equal("profiles" in mig.config, false);
    assert.equal("profile" in mig.config, false);

    // change 级覆盖：白名单内生效，白名单外被拒并 warning
    const ch = loadEffectivePolicy({
      repoDir: repo,
      env,
      changeOverride: {
        batch: { maxConcurrentCardsPerChange: 4, conflictPolicy: "merge-card" },
        mergeQueue: { mode: "per-change" },
        "rework.maxReworkRounds": 9,
      },
    });
    assert.equal(ch.config.batch.maxConcurrentCardsPerChange, 4);
    assert.equal(ch.config.batch.conflictPolicy, "serialize", "白名单外字段被忽略");
    assert.equal(ch.config.mergeQueue.mode, "per-change", "change 不能改 mergeQueue（保持 profile 值）");
    assert.equal(ch.config.rework.maxReworkRounds, 3);
    assert.ok(ch.warnings.some((w) => w.includes("not allowed")), "越权覆盖记 warning");
    assert.ok(CHANGE_OVERRIDE_KEYS.includes("batch.maxCardsTotal"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tide-policy：非法值/未知键/坏 JSON fail-open 回上一层，sha 随生效配置变化", () => {
  const { dir, repo, env } = tmpRoot();
  try {
    writePolicy(path.join(env.FACET_HOME, "tide-policy.json"), {
      version: 1,
      batch: {
        maxConcurrentCardsPerChange: 99, // 越界
        conflictPolicy: "yolo", // 非法枚举
        maxCardsTotal: 12,
        hardMaxCardsTotal: 4, // 小于 maxCardsTotal → 被夹回
        nope: 1, // 未知键
      },
    });
    const res = loadEffectivePolicy({ repoDir: repo, env });
    assert.equal(res.config.batch.maxConcurrentCardsPerChange, 3, "越界回默认");
    assert.equal(res.config.batch.conflictPolicy, "serialize", "非法枚举回默认");
    assert.equal(res.config.batch.maxCardsTotal, 12, "合法值生效");
    assert.equal(res.config.batch.hardMaxCardsTotal, 12, "hardMax 至少不小于 maxCardsTotal");
    assert.ok(res.warnings.some((w) => w.includes("invalid batch.maxConcurrentCardsPerChange")));
    assert.ok(res.warnings.some((w) => w.includes("unknown key 'batch.nope'")));
    assert.notEqual(res.policySha, policyShaOf(DEFAULT_POLICY), "生效配置变了 sha 也变");

    // 坏 JSON：记 warning，返回默认
    writeFileSync(path.join(env.FACET_HOME, "tide-policy.json"), "{ not json");
    const broken = loadEffectivePolicy({ repoDir: repo, env });
    assert.deepEqual(broken.config, JSON.parse(JSON.stringify(DEFAULT_POLICY)));
    assert.ok(broken.warnings.some((w) => w.includes("unreadable or invalid JSON")));
    assert.equal(broken.sources.find((s) => s.label === "global")?.ok, false);

    // 不存在的 profile：回退基础配置 + warning
    const nf = loadEffectivePolicy({ repoDir: repo, env, profile: "ghost" });
    assert.equal(nf.profile, null);
    assert.ok(nf.warnings.some((w) => w.includes("profile 'ghost' not found")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tide-policy CLI：--repo --json 输出生效配置与 sha", () => {
  const { dir, repo, env } = tmpRoot();
  try {
    writePolicy(path.join(repo, ".tide", "policy.json"), { version: 1, batch: { maxConcurrentCardsPerChange: 5 } });
    const cli = path.resolve(import.meta.dirname, "../lib/tide-policy.js");
    const out = execFileSync(process.execPath, [cli, "--repo", repo, "--json"], {
      encoding: "utf8",
      env: { ...process.env, FACET_HOME: env.FACET_HOME },
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.schema, POLICY_SCHEMA);
    assert.equal(parsed.config.batch.maxConcurrentCardsPerChange, 5);
    assert.equal(parsed.policySha, policyShaOf(parsed.config));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});