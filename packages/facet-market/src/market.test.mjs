// Package tests for packages/facet-market/src/market.js
// (store + pricing, adapted from the gateway-level market suites).

import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as shim from "../../../gateway/market.js";
import * as pkg from "./market.js";

test("shim re-exports match the package's named exports exactly", () => {
  const pkgKeys = Object.keys(pkg).sort();
  const shimKeys = Object.keys(shim).sort();
  assert.deepEqual(shimKeys, pkgKeys, "gateway/market.js shim must re-export the package's exports name-for-name");
  // Name equality alone admits a fake shim that redefines the same names with
  // different bindings; the move promises zero behavior change, so every
  // re-exported binding must be the package's own binding (===).
  const shimMap = Object.entries(shim).sort(([a], [b]) => a.localeCompare(b));
  const pkgMap = Object.entries(pkg).sort(([a], [b]) => a.localeCompare(b));
  for (const [name, shimBinding] of shimMap) {
    const pkgBinding = pkgMap.find(([n]) => n === name)?.[1];
    assert.equal(shimBinding, pkgBinding, `shim binding drifted from the package: ${name}`);
  }
});

// mkdtempSync makes a DIRECTORY; sqlite needs a file path inside it.
function dbFile() {
  const dir = mkdtempSync(join(tmpdir(), "fd-facet-market-"));
  return { dir, file: join(dir, "market.db") };
}

test("market: installMarketTables + createMarketStore round-trip (insert / settle / entitlement)", () => {
  const { dir, file } = dbFile();
  try {
    const db = new Database(file);
    pkg.installMarketTables(db);
    const market = pkg.createMarketStore(db);
    const row = market.insert({
      buyer: "a@example.test",
      packId: "pack-1",
      version: 1,
      kind: "once",
      price: 2,
      shareRate: 0.3,
      vendorEarned: 1.4,
      platformEarned: 0.6,
      charge: 2,
      credit: 0,
      idemKey: "buyer|pack-1|1",
      status: "pending",
    });
    assert.equal(row.status, "pending");
    assert.equal(row.vendorEarnedUsd, 1.4);
    assert.equal(row.platformEarnedUsd, 0.6);

    const settled = market.markSettled(row.id);
    assert.equal(settled.status, "settled");
    assert.equal(settled.settledAt >= row.createdAt, true);

    const entitlement = market.activeEntitlement("a@example.test", "pack-1");
    assert.equal(entitlement.id, row.id);
    assert.equal(market.activeEntitlement("b@example.test", "pack-1"), null);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("market: refunds invalidate the active entitlement (projection rule)", () => {
  const { dir, file } = dbFile();
  try {
    const db = new Database(file);
    pkg.installMarketTables(db);
    const market = pkg.createMarketStore(db);
    const row = market.insert({
      buyer: "a@example.test",
      packId: "pack-1",
      version: 1,
      kind: "once",
      price: 2,
      shareRate: 0.3,
      vendorEarned: 1.4,
      platformEarned: 0.6,
      charge: 2,
      credit: 0,
      idemKey: "buyer|pack-1|1",
      status: "pending",
    });
    market.markSettled(row.id);
    assert.notEqual(market.activeEntitlement("a@example.test", "pack-1"), null);

    market.insert({
      buyer: row.buyerEmail,
      packId: "pack-1",
      version: 1,
      kind: "once",
      price: 2,
      shareRate: 0.3,
      vendorEarned: 1.4,
      platformEarned: 0.6,
      charge: 2,
      credit: 0,
      direction: "refund",
      refId: row.id,
      status: "pending",
      idemKey: "refund|" + row.id,
    });
    const refund = market.byIdem("refund|" + row.id);
    market.markSettled(refund.id);
    assert.equal(market.activeEntitlement("a@example.test", "pack-1"), null);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("market: vendorEarnings is a projection (purchases - refunds - credit spent)", () => {
  const { dir, file } = dbFile();
  try {
    const db = new Database(file);
    pkg.installMarketTables(db);
    const market = pkg.createMarketStore(db);

    const buy = market.insert({
      buyer: "a@example.test",
      packId: "p",
      version: 1,
      kind: "once",
      price: 2,
      shareRate: 0.3,
      vendorSlug: "vend-1",
      vendorEarned: 1.4,
      platformEarned: 0.6,
      charge: 2,
      creditVendorSlug: "vend-1",
      credit: 1,
      status: "pending",
      idemKey: "buy|vend-1",
    });
    market.markSettled(buy.id);

    assert.deepEqual(market.vendorEarnings("vend-1"), {
      settledUsd: 1.4,
      pendingUsd: 0,
      creditSpentUsd: 1,
      availableCreditUsd: 0.4,
    });
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("market: parsePricing accepts null (free), valid once, valid period; rejects bad input", () => {
  assert.deepEqual(pkg.parsePricing(null), { pricing: null });
  assert.deepEqual(pkg.parsePricing({ kind: "once", priceUsd: 2 }), { pricing: { priceUsd: 2, kind: "once", periodDays: null } });
  assert.deepEqual(pkg.parsePricing({ kind: "period", priceUsd: 2.505, periodDays: 30 }), { pricing: { priceUsd: 2.51, kind: "period", periodDays: 30 } });
  assert.ok(pkg.parsePricing({ kind: "once", priceUsd: 0 }).error);
  assert.ok(pkg.parsePricing({ kind: "once", priceUsd: -1 }).error);
  assert.ok(pkg.parsePricing({ kind: "period", priceUsd: 2, periodDays: 0 }).error);
  assert.ok(pkg.parsePricing({ kind: "period", priceUsd: 2, periodDays: 1.5 }).error);
});