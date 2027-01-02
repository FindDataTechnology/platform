// market-publish-fanout: every committed publish leaves through ONE exit.
//
// Live bug this locks down (2027-01-02): a pack was renamed by calling
// registry.publishVersion() directly from an ops session. The row and the API
// updated, but marketplace.json / plaza exports kept serving the old name for
// days — those surfaces only refreshed from the HTTP route's onPublished hook.
// A publish that "worked" must not leave any read face stale.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.FACET_STORE_BACKEND = "sqlite";

const { createPackRegistry } = await import("../packages/facet-market/src/packs.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "market-hook-"));
const file = path.join(tmp, "packs.db");

function mintManifest(name, extra = {}) {
  return {
    // schema-version 2 manifests: display fields are required by the gates.
    name,
    description: `${name} description`,
    version: "1.0.0",
    ...extra,
  };
}

test("直调 registry 首次发布也会触发 onPublished", () => {
  const seen = [];
  const reg = createPackRegistry({ file, onPublished: (p) => seen.push(p) });
  const out = reg.publish({ email: "a@example.com", manifest: mintManifest("首包") });
  assert.ok(out.id, "publish 应返回 id");
  assert.equal(seen.length, 1, "首次发布必须走同一个出口");
  assert.equal(seen[0].id, out.id);
  assert.equal(seen[0].version, 1);
});

test("直调 registry 追加版本同样触发，且带上真实版本号", () => {
  const seen = [];
  const reg = createPackRegistry({ file, onPublished: (p) => seen.push(p) });
  const first = reg.publish({ email: "a@example.com", manifest: mintManifest("首包") });
  seen.length = 0;
  const next = reg.publishVersion({
    email: "a@example.com",
    id: first.id,
    manifest: mintManifest("改名后"),
  });
  assert.equal(next.version, 2);
  assert.deepEqual(seen, [{ id: first.id, version: 2 }]);
  // 读面必须已经能看到新名字（钩子在提交之后触发，不是回滚前）。
  assert.equal(reg.getVersion(first.id, 2).manifest.name, "改名后");
});

test("失败路径不触发钩子：未找到 / 非作者", () => {
  const seen = [];
  const reg = createPackRegistry({ file, onPublished: (p) => seen.push(p) });
  const pack = reg.publish({ email: "a@example.com", manifest: mintManifest("私有包") });
  seen.length = 0;

  assert.equal(reg.publishVersion({ email: "a@example.com", id: "nope", manifest: mintManifest("x") }).error, "not_found");
  assert.equal(
    reg.publishVersion({ email: "stranger@example.com", id: pack.id, manifest: mintManifest("偷改") }).error,
    "forbidden",
  );
  assert.deepEqual(seen, [], "被拒的发布不能广播，否则导出面会追一个不存在的版本");
});

test("监听器抛错不能把已提交的发布变成失败", () => {
  const reg = createPackRegistry({
    file,
    onPublished: () => {
      throw new Error("listener boom");
    },
  });
  const out = reg.publish({ email: "a@example.com", manifest: mintManifest("监听崩了也要成功") });
  assert.ok(out.id);
  assert.equal(reg.getVersion(out.id, 1).manifest.name, "监听崩了也要成功");
});
