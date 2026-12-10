#!/usr/bin/env node
// ── fd-memory-dev-domain — recall, projection, ledger boundary (2.x, 3.2) ────
//
//   node --test openspec/changes/fd-memory-dev-domain/tests/dev-domain.test.mjs
//
// This is a REAL run, not a mock: it opens a real SQLite file through RootDb,
// indexes real page rows, and reads them back through the same methods the
// service uses. The four things it holds down:
//
//   1.1  `dev` is `{wave, change}` in DOMAIN_KEYS, and an unknown key is refused
//        with the whole vocabulary named.
//   2.1  the declared key recalls: a `wave` page hits under `wave` and does NOT
//        hit under `case_no` (a composite value parked in a legal key is exactly
//        the misuse this change removes).
//   2.2  the ledger answers first; a projection behind it is reported `stale`,
//        never silently preferred, and a missing projection does not block the
//        read.
//   2.3  a page carrying a dev key may not carry a ledger-owned field —
//        MEMORY_IS_NOT_LEDGER — and an old `case_no` page keeps its own domain.
//   3.2  two changes of one wave are recalled together; another wave's page is
//        not mixed in; the `change` key answers on its own.
//
// TypeScript is loaded through Node's type stripping. `src/db.ts` imports its
// siblings as `./x.js` (the tsc convention), which node does not map back to the
// `.ts` source, so a resolve hook does that one rewrite. No build is involved.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PAAS = join(HERE, "..", "..", "..", "..");
const FDMEMORY = join(PAAS, "..", "fd-memory");
const DB_TS = join(FDMEMORY, "src", "db.ts");

const hasSibling = existsSync(DB_TS);

if (hasSibling) {
  registerHooks({
    resolve(specifier, context, next) {
      if ((specifier.startsWith("./") || specifier.startsWith("../")) && specifier.endsWith(".js") && context.parentURL?.includes("/src/")) {
        const candidate = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL);
        if (existsSync(fileURLToPath(candidate))) return next(candidate.href, context);
      }
      return next(specifier, context);
    },
  });
}

const fdm = hasSibling ? await import(DB_TS) : null;

/** One root per test, removed afterwards; the path is real, so SQLite is real. */
function withRoot(t) {
  const dir = mkdtempSync(join(tmpdir(), "fdm-dev-domain-"));
  const root = new fdm.RootDb(join(dir, "root.db"));
  t.after(() => {
    try {
      root.close();
    } catch {
      /* already closed */
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return root;
}

const PROJECT = "tide";

/** A projection page as the projector writes it: one key, plus the other as a tag. */
function devPage(root, { key, value, tag, status = "open" }) {
  root.indexPage(
    PROJECT,
    `${PROJECT}/notes/${key}-${value}.md`,
    "note",
    `${key} ${value}`,
    "body",
    {
      metadata: fdm.projectionMetadata({
        key,
        value,
        ledgerStatus: status,
        extra: tag ? { [tag[0]]: tag[1] } : {},
      }),
    },
  );
}

const wavePage = (root, { wave, change, status }) =>
  devPage(root, { key: "wave", value: wave, tag: change ? ["change", change] : null, status });

const changePage = (root, { change, wave, status }) =>
  devPage(root, { key: "change", value: change, tag: wave ? ["wave", wave] : null, status });

test("1.1 DOMAIN_KEYS reports dev as exactly {wave, change}", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  assert.deepEqual(fdm.RootDb.domainKeysByDomain().dev, ["wave", "change"]);
  assert.deepEqual(fdm.RootDb.domainKeyVocabulary(), [
    "case_no",
    "change",
    "instrument",
    "party",
    "sku",
    "supplier",
    "wave",
  ]);
  assert.equal(fdm.RootDb.domainOfKey("wave"), "dev");
  assert.equal(fdm.RootDb.domainOfKey("change"), "dev");
  assert.equal(fdm.RootDb.domainOfKey("case_no"), "lex", "the legacy key keeps its domain");
});

test("1.1 an unknown domain key is refused with the full list", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  const root = withRoot(t);
  assert.throws(
    () => root.pagesByDomainKey("sprint", "S1"),
    (err) => {
      assert.match(err.message, /sprint/);
      for (const key of fdm.RootDb.domainKeyVocabulary()) {
        assert.match(err.message, new RegExp(`\\b${key}\\b`), `error must name ${key}`);
      }
      return true;
    },
  );
});

test("2.1 a wave page recalls under wave and not under case_no", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  const root = withRoot(t);
  wavePage(root, { wave: "backlog-1796913922160", change: "fd-memory-dev-domain" });
  root.indexPage(PROJECT, `${PROJECT}/notes/lex.md`, "note", "case C1", "body", {
    metadata: { case_no: "C1" },
  });

  const hits = root.pagesByDomainKey("wave", "backlog-1796913922160");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].domain, "dev");
  assert.equal(hits[0].key, "wave");

  // The same value under a legal key: nothing. A composite `tide:wave:change`
  // string parked in `case_no` would have made this return a page.
  assert.deepEqual(root.pagesByDomainKey("case_no", "backlog-1796913922160"), []);
  assert.deepEqual(root.pagesByDomainKey("wave", "C1"), []);

  // The value → key map agrees: exactly one carrying key, in the dev domain.
  assert.deepEqual(root.domainKeysForValue("backlog-1796913922160", null), [
    { key: "wave", domain: "dev", count: 1 },
  ]);
});

test("2.1 the read face carries domain=dev and key=wave", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  const root = withRoot(t);
  wavePage(root, { wave: "W1", change: "A", status: "open" });
  const read = root.readDevProjection("wave", "W1", { status: "open" });
  assert.equal(read.domain, "dev");
  assert.equal(read.key, "wave");
  assert.equal(read.projection?.source, "projection");
  assert.equal(read.projection?.ledger_ref, "wave_ledger:W1");
});

test("2.2 the ledger answers first and a behind projection is stale", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  const root = withRoot(t);
  wavePage(root, { wave: "W1", change: "A", status: "open" });

  const fresh = root.readDevProjection("wave", "W1", { status: "open" });
  assert.equal(fresh.status, "open");
  assert.equal(fresh.source, "ledger");
  assert.equal(fresh.projection_state, "fresh");
  assert.equal(fresh.stale, false);

  // The xian ledger closed the wave; the page still says open.
  const moved = root.readDevProjection("wave", "W1", { status: "closed", updated_at: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(moved.status, "closed", "the ledger value must win, not the page's");
  assert.equal(moved.source, "ledger");
  assert.equal(moved.projection_state, "stale");
  assert.equal(moved.stale, true);
  assert.equal(moved.stale_reason, "ledger_moved");
  // The stale page is reported, not deleted: the disagreement is information.
  assert.equal(moved.projection?.ledger_status, "open");
});

test("2.2 a missing projection does not block the read", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  const root = withRoot(t);
  const read = root.readDevProjection("wave", "W-not-projected", { status: "open" });
  assert.equal(read.status, "open");
  assert.equal(read.source, "ledger");
  assert.equal(read.projection, null);
  assert.equal(read.projection_state, "missing");
  assert.equal(read.stale, false, "absent is not stale — the ledger still answered");
  assert.equal(read.ledger_ref, "wave_ledger:W-not-projected");
});

test("2.2 without a ledger row the projection is readable but never authoritative", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  const root = withRoot(t);
  wavePage(root, { wave: "W1", change: "A", status: "open" });
  const read = root.readDevProjection("wave", "W1", null);
  assert.equal(read.source, "projection");
  assert.equal(read.status, "open");
  assert.equal(read.stale, true);
  assert.equal(read.stale_reason, "ledger_unavailable");
});

test("2.2 the projection builder stamps source and ledger_ref, never status", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  const meta = fdm.projectionMetadata({ key: "change", value: "fd-memory-dev-domain", ledgerStatus: "running", extra: { wave: "W1" } });
  assert.deepEqual(meta, {
    change: "fd-memory-dev-domain",
    wave: "W1",
    source: "projection",
    ledger_ref: "task_ledger:change=fd-memory-dev-domain",
    ledger_status: "running",
  });
  assert.equal("status" in meta, false, "the snapshot is namespaced; it must not look like ledger truth");
});

test("2.3 a page cannot set ledger state — MEMORY_IS_NOT_LEDGER", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  const root = withRoot(t);

  assert.throws(
    () =>
      root.indexPage(PROJECT, `${PROJECT}/notes/forged.md`, "note", "wave W1", "body", {
        metadata: { wave: "W1", status: "closed" },
      }),
    (err) => {
      assert.equal(err.name, "LedgerAuthorityError");
      assert.equal(err.code, "MEMORY_IS_NOT_LEDGER");
      assert.equal(err.path, "metadata.status");
      assert.match(err.message, /PROJECTION/);
      return true;
    },
  );

  // Refused means refused: nothing landed, so the recall face cannot show a page
  // that disagrees with a ledger it never touched.
  assert.deepEqual(root.pagesByDomainKey("wave", "W1"), []);

  // The same field on a non-dev page is ordinary metadata — unchanged behaviour.
  assert.equal(fdm.refuseLedgerAuthority({ case_no: "C1", status: "settled" }), null);
  assert.equal(fdm.refuseLedgerAuthority({ harness: "claude-code" }), null);
  assert.equal(fdm.refuseLedgerAuthority(null), null);
});

test("2.3 every ledger-owned field is refused, the snapshot is not", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  for (const field of fdm.LEDGER_OWNED_FIELDS) {
    const refusal = fdm.refuseLedgerAuthority({ change: "A", [field]: "x" });
    assert.equal(refusal?.code, "MEMORY_IS_NOT_LEDGER", `${field} must be refused`);
    assert.equal(refusal.path, `metadata.${field}`);
  }
  assert.equal(fdm.refuseLedgerAuthority({ change: "A", ledger_status: "open" }), null);
});

test("2.3 an old case_no page is not reclassified", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  const root = withRoot(t);
  root.indexPage("lex", "lex/notes/c1.md", "note", "C1", "body", { metadata: { case_no: "C1" } });
  assert.deepEqual(root.domainKeysForValue("C1", null), [{ key: "case_no", domain: "lex", count: 1 }]);
  assert.deepEqual(root.pagesByDomainKey("wave", "C1"), []);
  assert.deepEqual(root.pagesByDomainKey("change", "C1"), []);
});

test("3.2 one wave recalls its two changes; the other wave does not leak in", (t) => {
  if (!hasSibling) return t.skip("fd-memory sibling not checked out");
  const root = withRoot(t);
  // Two change pages of wave W1, one of W2 — each is a projection of ITS change
  // ledger row, and carries the wave as a tag so the wave recall can find it.
  changePage(root, { change: "A", wave: "W1", status: "open" });
  changePage(root, { change: "B", wave: "W1", status: "open" });
  changePage(root, { change: "C", wave: "W2", status: "open" });
  wavePage(root, { wave: "W1", status: "open" });

  const w1 = root.pagesByDomainKey("wave", "W1").map((r) => r.path).sort();
  assert.deepEqual(w1, [
    `${PROJECT}/notes/change-A.md`,
    `${PROJECT}/notes/change-B.md`,
    `${PROJECT}/notes/wave-W1.md`,
  ]);
  assert.equal(w1.some((p) => p.includes("change-C")), false, "another wave's page must not be recalled");

  // The change key answers on its own, and only for the page that carries it.
  const b = root.pagesByDomainKey("change", "B");
  assert.equal(b.length, 1);
  assert.equal(b[0].domain, "dev");
  assert.deepEqual(root.pagesByDomainKey("change", "D"), []);

  // A dev read for a change value resolves through the change's ledger row, and
  // a page that also names a wave must not borrow the wave's ledger_ref.
  const read = root.readDevProjection("change", "C", { status: "closed" });
  assert.equal(read.key, "change");
  assert.equal(read.status, "closed");
  assert.equal(read.ledger_ref, "task_ledger:change=C");
  assert.equal(read.projection_state, "stale", "the page recorded open, the ledger says closed");
  assert.equal(read.projection?.ledger_ref, "task_ledger:change=C");
});

test("2.1/2.2 the two repos agree on what `dev` means", async () => {
  const paas = await import(join(PAAS, "lib", "pack-memory.js"));
  assert.deepEqual(paas.DOMAIN_KEYS_BY_DOMAIN.dev, ["wave", "change"]);
  assert.equal(paas.domainOfKey("wave"), "dev");
  assert.equal(paas.domainOfKey("change"), "dev");
});
