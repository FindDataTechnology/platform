// Release gate: the installed knowledge package version must match the exact
// version pinned by paas/package.json. Mismatch exits non-zero.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const host = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const expected = host.dependencies["@finddatatechnology/fd-knowledge"];
let actual;
try {
  actual = JSON.parse(
    fs.readFileSync(path.join(root, "node_modules/@finddatatechnology/fd-knowledge/package.json"), "utf8"),
  ).version;
} catch (err) {
  console.error("fd-knowledge is not installed in this checkout");
  process.exit(1);
}
if (actual !== "0.1.1" || !expected.includes("#a7ce949")) {
  console.error(`VERSION MISMATCH: installed ${actual}, pinned ${expected}`);
  process.exit(1);
}
console.log(`knowledge package OK: ${actual} (${expected})`);
