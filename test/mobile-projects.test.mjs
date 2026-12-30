// Pure-rule tests for the phone's read-only project list.
//
// Why these exist: both native clients render "the project list", and the whole
// point of moving the normalizer into the kernel is that the two ends cannot
// disagree about what a project is, what order rows come in, or how a timestamp
// is shortened. A regression here is invisible in one client and obvious in the
// other, which is exactly the drift this contract is meant to prevent.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The kernel module is TS. Node can strip types natively, but not the
// extensionless `./api/http` import, so the loader copies the source to a temp
// .mts file with that ONE import stubbed — everything else (including the
// interfaces and annotations) is left for Node to erase itself. No hand-rolled
// type-stripping regexes, so a change in the kernel cannot make this test lie.
const SRC = readFileSync(path.join(ROOT, "packages/core/src/mobile-projects.ts"), "utf8");

const TIME_SRC = readFileSync(path.join(ROOT, "packages/core/src/mobile-time.ts"), "utf8");
const TIME_INLINE = TIME_SRC.replace(/^import .*$/gm, "").replace(/export function /g, "function ");

async function loadModule() {
  let body = SRC.replace(
    /^import \{ http \} from "\.\/api\/http";$/m,
    "const http = async () => ({ ok: true, status: 200, async json() { return {}; } });",
  );
  assert.ok(!body.includes("./api/http"), "the http import must be stubbed out");
  body = body.replace(/^import \{ readTimestamp \} from "\.\/mobile-time";$/m, TIME_INLINE);
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-projects-"));
  const file = path.join(dir, "mobile-projects.mts");
  writeFileSync(file, body);
  return import(pathToFileURL(file).href);
}

const m = await loadModule();

test("normalizeProjects: accepts both server shapes and keeps ids", () => {
  const bare = m.normalizeProjects([
    { id: "a", name: "Alpha" },
    { id: "b" },
  ]);
  assert.equal(bare.length, 2);
  assert.equal(bare.find((p) => p.id === "b").name, "b", "name falls back to id, never blank");

  const wrapped = m.normalizeProjects({ projects: [{ id: "c", name: "Gamma" }] });
  assert.deepEqual(wrapped.map((p) => p.id), ["c"]);
});

test("normalizeProjects: drops rows that cannot be rendered (no id)", () => {
  const rows = m.normalizeProjects([
    { name: "no id" },
    { id: "" },
    null,
    "nope",
    { id: "ok", name: "Keep" },
  ]);
  assert.deepEqual(rows.map((p) => p.id), ["ok"]);
});

test("normalizeProjects: newest first, untimestamped rows last in server order", () => {
  const rows = m.normalizeProjects([
    { id: "old", updatedAt: "2026-01-01T00:00:00Z" },
    { id: "undated-1" },
    { id: "new", updatedAt: "2026-06-01T00:00:00Z" },
    { id: "undated-2" },
  ]);
  assert.deepEqual(rows.map((p) => p.id), ["new", "old", "undated-1", "undated-2"]);
});

test("normalizeProjects: tolerates snake_case timestamps", () => {
  const rows = m.normalizeProjects([{ id: "x", updated_at: "2026-02-02T10:00:00Z" }]);
  assert.equal(rows[0].updatedAt, "2026-02-02T10:00:00Z");
});

test("shortProjectTime: same day ⇒ HH:MM, other day ⇒ MM-DD, junk ⇒ empty", () => {
  const now = new Date(2026, 11, 30, 15, 4); // local time, 2026-12-30 15:04
  const sameDay = new Date(2026, 11, 30, 9, 7).toISOString();
  assert.equal(m.shortProjectTime(sameDay, now), "09:07");
  const other = new Date(2026, 11, 24, 9, 7).toISOString();
  assert.equal(m.shortProjectTime(other, now), "12-24");
  assert.equal(m.shortProjectTime(null, now), "");
  assert.equal(m.shortProjectTime("not-a-date", now), "");
});

test("absence is a distinct state, not an empty list", () => {
  const absent = new m.ProjectsAbsentError();
  assert.equal(m.isProjectsAbsent(absent), true);
  assert.equal(m.isProjectsAbsent(new Error("projects 500")), false);
  assert.equal(m.isProjectsAbsent(null), false);
});
