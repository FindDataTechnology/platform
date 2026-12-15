// Verifier probe: the REAL changes dir, real route handler, real tasks.yaml.
import express from "/Users/chengsishi/finddata/paas-tide-drive-change-proposal-review-gate-wt/node_modules/express/index.js";
import { registerTidePlanRoutes } from "/Users/chengsishi/finddata/paas-tide-drive-change-proposal-review-gate-wt/facet/tide-plan-routes.js";
import { loadTaskPlanFile } from "/Users/chengsishi/finddata/paas-tide-drive-change-proposal-review-gate-wt/server/tide-task-plan.js";
import fs from "node:fs";

const changesDir = "/Users/chengsishi/finddata/paas-tide-drive-change-proposal-review-gate-wt/openspec/changes";
const app = express();
registerTidePlanRoutes(app, { resolveUser: () => ({ email: "v@local" }), changesDir });
const server = app.listen(0, "127.0.0.1", async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const id of ["change-proposal-review-gate", "no-such-change"]) {
    const r = await fetch(`${base}/api/tide/changes/${id}/plan`);
    const body = await r.json();
    console.log(`${id}: HTTP ${r.status} ok=${body.ok} code=${body.code ?? "-"} approvalStatus=${body.approvalStatus ?? "-"} cards=${body.cards?.length ?? "-"} flow=${JSON.stringify(body.flow ?? null)}`);
    if (id === "change-proposal-review-gate" && body.ok) {
      const plan = loadTaskPlanFile(`${changesDir}/${id}/tasks.yaml`, { changeId: id });
      const same = body.cards.length === plan.tasks.length && body.cards.every((c, i) =>
        c.id === plan.tasks[i].id && c.kind === plan.tasks[i].kind &&
        JSON.stringify(c.needs) === JSON.stringify(plan.tasks[i].needs) &&
        JSON.stringify(c.acceptance) === JSON.stringify(plan.tasks[i].acceptance) &&
        JSON.stringify(c.fileWhitelist) === JSON.stringify(plan.tasks[i].files));
      console.log(`  field-by-field vs real tasks.yaml: ${same ? "IDENTICAL" : "DRIFT"}`);
      console.log("  cards:", body.cards.map((c) => `${c.id}/${c.kind}`).join(" "));
    }
  }
  server.close();
});
