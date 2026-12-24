// 出片门：Builder 建队认知面 docs 必须进 runtime 镜像。
//
// 为什么（add-bench-ontology-event-awareness 1.3，2026-12-24 上线后补）：
// Builder 种子与 persona 按路径引用 docs/bench-ontology-guide.md 与三份 Builder
// 种子；Dockerfile 运行阶段是显式白名单 COPY，漏掉 docs/ 时 pod 内没有这些文件
// （/app/docs 不存在），persona 照着路径读会 ENOENT，而镜像照常起、smoke 门抓
// 不到。本闸从 Dockerfile 文本断言「运行阶段」有每份文件的 COPY 行：上一行
// 的 builder 阶段 `COPY . .` 不算数，必须精确出现在最后一个 FROM 之后。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const REQUIRED_DOCS = [
  "bench-ontology-guide.md",
  "fleet-architect.seed.json",
  "blueprint-architect.seed.json",
  "fleet-templates/team-builder-fleet.seed.json",
];

/** Dockerfile 运行阶段（最后一个 FROM 之后）已被 COPY 进镜像的 docs 相对路径。 */
export function builderDocsShippedPaths(dockerfileText) {
  const idx = dockerfileText.lastIndexOf("\nFROM ");
  const runtime = idx < 0 ? dockerfileText : dockerfileText.slice(idx);
  const shipped = new Set();
  for (const line of runtime.split("\n")) {
    const m = line.match(/^\s*COPY\s+.*--from=builder\s+(.*)$/);
    if (!m) continue;
    for (const token of m[1].trim().split(/\s+/)) {
      if (token.startsWith("/app/docs/")) shipped.add(token.slice("/app/docs/".length));
    }
  }
  return shipped;
}

export function builderDocsShipped(dockerfileText) {
  const shipped = builderDocsShippedPaths(dockerfileText);
  return REQUIRED_DOCS.every((p) => shipped.has(p));
}

test("Dockerfile 运行阶段 COPY 了四份 Builder 建队 docs", () => {
  const text = readFileSync(resolve(ROOT, "Dockerfile"), "utf8");
  const shipped = builderDocsShippedPaths(text);
  const missing = REQUIRED_DOCS.filter((p) => !shipped.has(p));
  assert.deepEqual(
    missing,
    [],
    `Dockerfile 运行时缺少 docs COPY：${missing.join(", ")}（应 COPY --from=builder /app/docs/... 到 ./docs/...）`,
  );
});

test("四份 docs 文件在仓库里真实存在（否则 COPY 会打红整个镜像构建）", () => {
  for (const rel of REQUIRED_DOCS) {
    assert.ok(existsSync(resolve(ROOT, "docs", rel)), `缺少 docs/${rel}`);
  }
});

test("门自身有效：拿掉 docs COPY 行必须判红（builder 阶段 COPY . . 不算数）", () => {
  const text = readFileSync(resolve(ROOT, "Dockerfile"), "utf8");
  const broken = text.replace(
    /^COPY --chown=node:node --from=builder \/app\/docs\/[^\n]*\n/gm,
    "",
  );
  assert.notEqual(broken, text, "回归样本失效：Dockerfile 里已找不到 /app/docs COPY 行");
  assert.ok(!builderDocsShipped(broken), "拿掉 docs COPY 行后仍判绿，门已失效");
});

test("门自身有效：只漏 guide 一份也必须判红", () => {
  const text = readFileSync(resolve(ROOT, "Dockerfile"), "utf8");
  const broken = text.replaceAll("/app/docs/bench-ontology-guide.md ", "");
  assert.notEqual(broken, text, "回归样本失效：Dockerfile 里已找不到 guide 的 COPY token");
  assert.ok(!builderDocsShipped(broken), "漏掉 bench-ontology-guide.md 仍判绿，门已失效");
});