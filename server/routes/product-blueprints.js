// 产品蓝图故事状态的只读 REST 面（product-blueprints/mobile-clients.yaml
// S-mobile-control-plane-read A1：手机控制面要能看到「故事 status/verdict」，且数字与
// 桌面同一端点一致）。
//
//   GET /api/product-blueprints            全部蓝图 + 全部故事扁平表
//   GET /api/product-blueprints?blueprint=mobile-clients   只读一份蓝图
//       200 { ok:true, schema:"product-blueprints/1", generatedAt, root, absent,
//             blueprints:[{id,file,version,updated,schema,storyCount,done,error}],
//             stories:[{id,blueprint,blueprintVersion,asA,iWant,soThat,status,
//                       statusKnown,statusDeclared,verdict,acceptanceCount,
//                       acceptanceIds,roles,domains}],
//             summary:{blueprints,stories,byStatus,verified,ready,unknown,undeclared},
//             errors:[{code,path,message}] }
//
// 读失败才有 500；「这个部署没有 product-blueprints 目录」是 200 + absent=true
// （手机端据此说「这个实例没有产品蓝图」，而不是渲染成 0 条故事）。

import { PRODUCT_BLUEPRINTS_SCHEMA, listBlueprintStories } from "../../lib/product-blueprint-stories.js";

export function registerProductBlueprintRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerProductBlueprintRoutes requires app");
  const root = ctx.productBlueprintsRoot ?? undefined;

  app.get("/api/product-blueprints", (req, res) => {
    try {
      const blueprint = typeof req.query?.blueprint === "string" ? req.query.blueprint : null;
      const report = listBlueprintStories({ root, blueprint });
      res.json({ ok: true, ...report });
    } catch (err) {
      res.status(500).json({
        ok: false,
        schema: PRODUCT_BLUEPRINTS_SCHEMA,
        error: { code: "INTERNAL", message: (err && err.message) || String(err) },
      });
    }
  });
}
