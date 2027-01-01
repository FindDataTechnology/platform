import test from "node:test";
import assert from "node:assert/strict";
import {
  createMemoryPackDistributionReleaseStore,
  normalizeDistributionRelease,
  PACK_DISTRIBUTION_RELEASE_SCHEMA,
} from "./pack-distribution-release-store.js";

function releaseFixture(overrides = {}) {
  return {
    schema: "pack-distribution-plan/1",
    ability: { id: "pack.distribute", version: "1.2.0" },
    generatedAt: "2027-01-01T10:00:00.000Z",
    pack: { id: "pack-test-1", name: "模型训练工作台", version: "1.0.0", counts: { skills: 1, dashboards: 1 } },
    share: { publicUrl: "https://pages.example.test/p/demo/", shareUrl: "https://pages.example.test/p/demo/" },
    publish: {
      target: "fd-pages",
      siteId: "sit_demo",
      shareId: "sh_demo",
      slug: "demo",
      publicUrl: "https://pages.example.test/p/demo/",
      qrUrl: "https://pages.example.test/p/demo/qr.svg",
      version: 2,
      publishedAt: "2027-01-01T10:00:00.000Z",
    },
    targets: [
      { id: "workbuddy", label: "WorkBuddy", mode: "semi-auto", status: "ready" },
      {
        id: "fd-pages",
        label: "fd-pages 静态托管",
        mode: "auto",
        status: "published",
        siteId: "sit_demo",
        shareId: "sh_demo",
        slug: "demo",
        publicUrl: "https://pages.example.test/p/demo/",
        qrUrl: "https://pages.example.test/p/demo/qr.svg",
        version: 2,
        publishedAt: "2027-01-01T10:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

test("normalizeDistributionRelease accepts a real published target and derives a stable id", () => {
  const norm = normalizeDistributionRelease({ release: releaseFixture(), tenantId: "t1", actor: "alice" });
  assert.equal(norm.ok, true, norm.errors.join("; "));
  assert.equal(norm.record.schema, PACK_DISTRIBUTION_RELEASE_SCHEMA);
  assert.equal(norm.record.packId, "pack-test-1");
  assert.equal(norm.record.targetId, "fd-pages");
  assert.equal(norm.record.status, "published");
  assert.equal(norm.record.publicUrl, "https://pages.example.test/p/demo/");
  assert.equal(norm.record.qrUrl, "https://pages.example.test/p/demo/qr.svg");
  assert.equal(norm.record.platformVersion, 2);
  assert.equal(norm.record.createdBy, "alice");
  assert.match(norm.record.id, /^pdr_[0-9a-f]{16}$/);

  const again = normalizeDistributionRelease({ release: releaseFixture(), tenantId: "t1", actor: "bob" });
  assert.equal(again.record.id, norm.record.id);

  const v3 = normalizeDistributionRelease({
    release: releaseFixture({
      publish: { ...releaseFixture().publish, version: 3, publicUrl: "https://pages.example.test/p/demo/" },
      targets: releaseFixture().targets.map((t) => (t.id === "fd-pages" ? { ...t, version: 3 } : t)),
    }),
    tenantId: "t1",
  });
  assert.equal(v3.ok, true, v3.errors.join("; "));
  assert.notEqual(v3.record.id, norm.record.id, "new platform version should get a distinct release record");
});

test("normalizeDistributionRelease rejects ready-only, missing publicUrl and malformed plans", () => {
  const readyOnly = releaseFixture({
    targets: [{ id: "workbuddy", label: "WorkBuddy", status: "ready" }],
    publish: null,
    share: {},
  });
  let norm = normalizeDistributionRelease({ release: readyOnly });
  assert.equal(norm.ok, false);
  assert.match(norm.errors.join("\n"), /没有 status=published/);

  const badUrl = releaseFixture({
    targets: releaseFixture().targets.map((t) => (t.id === "fd-pages" ? { ...t, publicUrl: "javascript:alert(1)" } : t)),
    publish: { target: "fd-pages", publicUrl: "javascript:alert(1)" },
    share: {},
  });
  norm = normalizeDistributionRelease({ release: badUrl });
  assert.equal(norm.ok, false);
  assert.match(norm.errors.join("\n"), /publicUrl/);

  norm = normalizeDistributionRelease({ release: { schema: "wrong", pack: { name: "x" }, targets: [] } });
  assert.equal(norm.ok, false);
  assert.match(norm.errors.join("\n"), /pack-distribution-plan\/1/);
});

test("memory release store records, lists, shows and revokes with tenant isolation", async () => {
  const store = createMemoryPackDistributionReleaseStore();
  const first = await store.recordRelease({ release: releaseFixture(), tenantId: "t1", actor: "alice" });
  assert.equal(first.created, true);
  assert.equal(first.release.status, "published");
  assert.ok(first.release.createdAt);

  const again = await store.recordRelease({ release: releaseFixture(), tenantId: "t1", actor: "bob" });
  assert.equal(again.created, false);
  assert.equal(again.release.id, first.release.id);

  let list = await store.listReleases({ tenantId: "t1" });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, first.release.id);
  assert.equal("release" in list[0], false, "list rows omit the full release snapshot");
  assert.equal((await store.listReleases({ tenantId: "t2" })).length, 0);

  const detail = await store.getRelease({ tenantId: "t1", id: first.release.id });
  assert.equal(detail.release.schema, "pack-distribution-plan/1");
  assert.equal(await store.getRelease({ tenantId: "t2", id: first.release.id }), null);

  const revoked = await store.revokeRelease({ tenantId: "t1", id: first.release.id, actor: "carol", reason: "下线" });
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.revokedBy, "carol");
  assert.equal(revoked.revokeReason, "下线");
  list = await store.listReleases({ tenantId: "t1", status: "revoked" });
  assert.equal(list.length, 1);
  await assert.rejects(
    () => store.revokeRelease({ tenantId: "t1", id: "pdr_missing", actor: "carol" }),
    (err) => err.code === "PACK_DISTRIBUTION_RELEASE_NOT_FOUND",
  );
  await assert.rejects(
    () => store.recordRelease({ release: releaseFixture({ targets: [{ id: "workbuddy", status: "ready" }] }) }),
    (err) => err.code === "PACK_DISTRIBUTION_RELEASE_INVALID",
  );
});

test("release store persists share expiry and keeps public telemetry events attributed to the latest release", async () => {
  const store = createMemoryPackDistributionReleaseStore();
  const fixture = releaseFixture({
    publish: { ...releaseFixture().publish, expiresAt: "2027-02-01T00:00:00.000Z" },
    targets: releaseFixture().targets.map((t) => (t.id === "fd-pages" ? { ...t, expiresAt: "2027-02-01T00:00:00.000Z" } : t)),
  });
  const norm = normalizeDistributionRelease({ release: fixture, tenantId: "t1", actor: "alice" });
  assert.equal(norm.ok, true, norm.errors.join("; "));
  assert.equal(norm.record.expiresAt, "2027-02-01T00:00:00.000Z");
  assert.equal(norm.record.summary.expiresAt, "2027-02-01T00:00:00.000Z");

  const first = await store.recordRelease({ release: fixture, tenantId: "t1", actor: "alice" });
  assert.equal(first.release.expiresAt, "2027-02-01T00:00:00.000Z");
  const list = await store.listReleases({ tenantId: "t1" });
  assert.equal(list[0].expiresAt, "2027-02-01T00:00:00.000Z");

  const view = await store.recordEvent({ siteId: "sit_demo", shareId: "sh_demo", eventType: "view", path: "/p/demo/", referrer: null, userAgent: "test-agent" });
  assert.equal(view.recorded, true);
  assert.equal(view.releaseId, first.release.id);
  assert.equal((await store.recordEvent({ siteId: "sit_demo", shareId: "sh_demo", eventType: "view" })).recorded, true);
  assert.equal((await store.recordEvent({ siteId: "sit_demo", shareId: "sh_demo", eventType: "qr_click" })).recorded, true);
  assert.equal((await store.recordEvent({ siteId: "sit_demo", shareId: "sh_demo", eventType: "copy_command" })).recorded, true);
  assert.equal((await store.recordEvent({ siteId: "sit_unknown", shareId: "sh_unknown", eventType: "view" })).recorded, false);

  const stats = await store.getReleaseEventStats({ tenantId: "t1", releaseId: first.release.id });
  assert.equal(stats.total, 4);
  assert.equal(stats.byType.view, 2);
  assert.equal(stats.byType.qr_click, 1);
  assert.equal(stats.byType.copy_command, 1);
  assert.ok(stats.lastEventAt);
  assert.equal((await store.getReleaseEventStats({ tenantId: "t2", releaseId: first.release.id })).total, 0);

  await assert.rejects(
    () => store.recordEvent({ siteId: "sit_demo", shareId: "sh_demo", eventType: "evil" }),
    (err) => err.code === "PACK_DISTRIBUTION_EVENT_INVALID",
  );
  await assert.rejects(
    () => store.recordEvent({ siteId: "", shareId: "", eventType: "view" }),
    (err) => err.code === "PACK_DISTRIBUTION_EVENT_INVALID",
  );
});
