// postinstall-web.js 必须在构建 web/ 之前把 adapter peers 链进 packages/facet-components。
//
// 2026-12-31：app-build（android APK）、app-e2e 与 CI 的根 `npm ci` 全部倒在
// `Rollup failed to resolve import "@base-ui/react/combobox"`，因为该包自身不带引擎，
// @base-ui/react、echarts、shiki 都是宿主 peer，而 fresh checkout 里 web/node_modules
// 从包目录向上并不可见。当时只有 Dockerfile / Dockerfile.facet / mobile-gates.yml
// 单独插了 link-adapter-peers，凡是走 postinstall 构建 web 的入口都没覆盖。
// 这条测试钉住“一个入口覆盖所有入口”的顺序：先链 peer，再 build。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(root, "scripts", "postinstall-web.js"), "utf8");

test("postinstall-web runs the adapter-peer linker", () => {
  assert.match(src, /link-adapter-peers\.mjs/, "must invoke scripts/link-adapter-peers.mjs");
});

test("the peer linker runs BEFORE the web build", () => {
  const iPeer = src.indexOf("link-adapter-peers.mjs");
  const iBuild = src.lastIndexOf('["run", "build"]');
  assert.ok(iPeer > 0 && iBuild > 0, "both steps must be present");
  assert.ok(iPeer < iBuild, "peers must be wired before vite runs, or the build cannot resolve @base-ui/*");
});

test("a peer that is missing does not silently pass the build", () => {
  // 链接失败只记录不改退出码：真正缺包时必须让 build 自己亮红并点名模块。
  assert.match(src, /peers\.status !== 0/, "the linker's non-zero status must be inspected");
  assert.match(src, /continuing to the build/, "and reported, not swallowed");
});
