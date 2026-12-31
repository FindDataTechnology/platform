// 出片门：镜像运行时 COPY 了 packs/。
//
// 为什么（refresh-builtin-pack-manifests-on-boot）：builtin-pack-bootstrap
// 启动时从 `/app/packs/<id>/manifest.json` 读 manifest；镜像 Dockerfile 若没
// COPY 该目录，pod 日志只是 `[packs] bootstrap 'knowledge' skipped: ENOENT`，
// /api/config 的 surfaces 永远空，内置 pack 全部不生效——静默假通过而非
// 崩溃，smoke 门抓不到。本闸从 Dockerfile 文本断言「运行阶段有
// COPY --from=builder /app/packs … ./packs」这一行。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Dockerfile 运行阶段的 COPY 行里是否精确 copy 了 packs/（--chown + --from=builder + ./packs）。 */
export function packsShipped(dockerfileText) {
  return [...dockerfileText.matchAll(
    /^\s*COPY\s+--chown=[^\s]+\s+--from=builder\s+\/app\/packs\s+\.\/packs\s*$/gm,
  )].length > 0;
}

test("Dockerfile 运行阶段 COPY 了 packs/", () => {
  const text = readFileSync(resolve(ROOT, "Dockerfile"), "utf8");
  assert.ok(packsShipped(text), "Dockerfile 运行时缺少 `COPY --chown=node:node --from=builder /app/packs ./packs`");
});

test("门自身有效：拿掉该 COPY 行必须判红", () => {
  const text = readFileSync(resolve(ROOT, "Dockerfile"), "utf8");
  const broken = text.replace(
    /^COPY --chown=node:node --from=builder \/app\/packs \.\/packs$/gm,
    "",
  );
  assert.notEqual(broken, text, "回归样本失效：Dockerfile 里已找不到 packs COPY 行");
  assert.ok(!packsShipped(broken), "拿掉 COPY 行后仍判绿，门已失效");
});