// Workbench spec 读面（add-workbench-runtime 4.1）：两个宿主读同一份 spec 目录。
//
// GET /api/workbench-specs        列表（id / title / surface / groups / digest）
// GET /api/workbench-specs/:id    单份 workbench-spec/1（原样 JSON + digest）
//
// 目录默认 `packages/facet-components/spec/examples`，可用 FACET_WORKBENCH_SPECS_DIR 覆盖。
// 只读、与 /api/ability-catalog 同口径（匿名可读，不写盘）。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { workbenchSpecDigest } from "../packages/facet-components/src/workbench/spec.mjs";

const DEFAULT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/facet-components/spec/examples");

export function resolveWorkbenchSpecsDir(dir) {
  return dir || process.env.FACET_WORKBENCH_SPECS_DIR || DEFAULT_DIR;
}

export function loadWorkbenchSpecs(dir) {
  const root = resolveWorkbenchSpecsDir(dir);
  let names = [];
  try {
    names = fs.readdirSync(root).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const specs = [];
  for (const name of names) {
    try {
      const spec = JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
      if (spec && typeof spec === "object" && spec.id) specs.push(spec);
    } catch {
      /* 损坏的 spec 不进列表：读面宁缺勿假 */
    }
  }
  return specs;
}

// 鉴权由宿主的前置中间件统一把关；这条路由只读本地 spec 目录，不需要身份参数。
export function registerWorkbenchSpecRoutes(app, { dir } = {}) {
  // req 是路由契约的一部分（Express 只给位置），这条只读接口不需要它。
  app.get("/api/workbench-specs", (_req, res) => {
    const specs = loadWorkbenchSpecs(dir).map((spec) => ({
      id: spec.id,
      title: spec.title ?? spec.id,
      surface: spec.surface ?? "dashboard",
      groups: Array.isArray(spec.groups) ? spec.groups.length : 1,
      digest: workbenchSpecDigest(spec),
    }));
    res.setHeader("cache-control", "no-store");
    res.json({ ok: true, schema: "workbench-specs/1", count: specs.length, specs });
  });

  app.get("/api/workbench-specs/:specId", (req, res) => {
    const specId = String(req.params?.specId ?? "").trim();
    const spec = loadWorkbenchSpecs(dir).find((candidate) => candidate.id === specId);
    if (!spec) {
      return res.status(404).json({ ok: false, error: "workbench_spec_not_found", specId });
    }
    res.setHeader("cache-control", "no-store");
    return res.json({ ok: true, schema: "workbench-spec/1", spec, digest: workbenchSpecDigest(spec) });
  });
}
