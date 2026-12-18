#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario (bare run is not a unit test)
// yongyi-memory 故事场景判据（openspec: yongyi-memory-story-evidence-batch1 起手，后续批次续写）。
// 每个场景必须是真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-yongyi-memory-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
void read;

const CHECKS = {
  "us-ym-cross-session.A1": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-cross-session.A2": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-handoff.A1": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-handoff.A2": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-agent-private.A1": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-agent-private.A2": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-pack-shared.A1": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-pack-shared.A2": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-temp-share.A1": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-temp-share.A2": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-admin-surface.A1": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-admin-surface.A2": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-temporal-truth.A1": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-temporal-truth.A2": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-links-network.A1": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-links-network.A2": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-recall-quality.A1": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-recall-quality.A2": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-handoff-closure.A1": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
  "us-ym-handoff-closure.A2": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
