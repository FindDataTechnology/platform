#!/usr/bin/env node
// Offline install-report dump for the sh4-commands-probe fixture
// (report-declarative-module-host-support 5.2).
//
// Runs against a throwaway TMP DB (never prod): installs the fixture on the dsh
// host, renders the claude-code contrast, and shows a no-modules pack keeps the
// old report shape. Writes JSON to argv[2] (default stdout).
//
//   node scripts/sh4-commands-pack-report.mjs [out.json]

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sh4-commands-report-"));
process.env.DB_PATH = path.join(TMP, "platform.db");
process.env.PLATFORM_DATA_DIR = TMP;
process.env.DSH_HOME = path.join(TMP, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const db = await import("../db.js");
await db.initDb();
const { installPack, declarativeModuleReport } = await import("../pack-store.js");

const fixture = JSON.parse(fs.readFileSync(path.join(HERE, "fixtures", "sh4-commands-pack.json"), "utf8"));

// 1. dsh cell install (the host a cell actually runs)
const dshInstall = await installPack({ packId: "sh4-commands-probe", version: 1, manifest: fixture });

// 2. same fixture on a landing-capable host (contrast: written vs unsupported)
const claudeCodeReport = declarativeModuleReport(fixture, "claude-code");

// 3. reverse control: a pack declaring no declarative modules must not carry
//    a modules field at all.
const plainInstall = await installPack({
  packId: "sh4-no-modules-control",
  version: 1,
  manifest: { name: "sh4 plain control", skills: [{ name: "plain", description: "x", content: "body" }] },
});

const out = {
  generatedAt: new Date().toISOString(),
  fixture,
  dsh_install_report: dshInstall.report,
  claude_code_contrast_modules: claudeCodeReport,
  no_modules_control_has_modules_field: "modules" in plainInstall.report,
};

const target = process.argv[2];
const text = JSON.stringify(out, null, 2);
if (target) fs.writeFileSync(target, text);
else console.log(text);
