// "Build" the tide dashboard pack assets: copy web-src/ → web/ and emit the
// manifest `dashboard` section with the files inlined (the market manifest is
// the only install channel, so the bytes ride the manifest exactly like
// skill.files — see lib/pack-dashboard-spec.js).
//
// There is no bundler here on purpose: the assets are plain ESM + CSS, so the
// "build" is a copy plus the inlining step, reproducible with zero node_modules.
//
// Usage: node build.mjs            # write web/ + manifest.fragment.json
//        node build.mjs --check    # verify the committed outputs are current
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { planDashboardAssets, validateDashboardSection } from "../../../../../lib/pack-dashboard-spec.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "web-src");
const OUT = join(HERE, "web");
const FRAGMENT = join(HERE, "manifest.fragment.json");

const FILES = ["index.html", "app.js", "app.css", "core.mjs"];
const check = process.argv.includes("--check");

const assets = {};
for (const name of FILES) {
  const abs = join(SRC, name);
  if (!existsSync(abs)) throw new Error(`missing asset source: ${abs}`);
  assets[`web/${name}`] = readFileSync(abs, "utf8");
}

const section = {
  title: "Tide Dashboard",
  assetsDir: "web/",
  entry: "web/index.html",
  height: 900,
  files: assets,
};

const errors = validateDashboardSection(section);
if (errors.length > 0) {
  console.error("dashboard section does not validate:");
  for (const e of errors) console.error(`  ${e.entry ?? ""}: ${e.error}`);
  process.exit(1);
}
const plan = planDashboardAssets(section);
if (!plan.ok) throw new Error("plan refused a validated section");

const rendered = `${JSON.stringify({ dashboard: section }, null, 2)}\n`;

if (check) {
  let bad = 0;
  for (const name of FILES) {
    const committed = join(OUT, name);
    if (!existsSync(committed)) {
      console.error(`web/${name} is missing — run: node build.mjs`);
      bad += 1;
      continue;
    }
    if (readFileSync(committed, "utf8") !== readFileSync(join(SRC, name), "utf8")) {
      console.error(`web/${name} is stale — run: node build.mjs`);
      bad += 1;
    }
  }
  if (!existsSync(FRAGMENT) || readFileSync(FRAGMENT, "utf8") !== rendered) {
    console.error("manifest.fragment.json is stale — run: node build.mjs");
    bad += 1;
  }
  if (bad > 0) process.exit(1);
  console.log(`ok: ${FILES.length} assets, ${plan.totalBytes} bytes, ${plan.fileCount} files`);
  process.exit(0);
}

mkdirSync(OUT, { recursive: true });
for (const name of FILES) copyFileSync(join(SRC, name), join(OUT, name));
writeFileSync(FRAGMENT, rendered, "utf8");
console.log(`wrote web/ (${FILES.length} files) + manifest.fragment.json — ${plan.totalBytes} bytes / ${plan.fileCount} files`);
console.log(`assets on disk: ${readdirSync(OUT).sort().join(", ")}`);
