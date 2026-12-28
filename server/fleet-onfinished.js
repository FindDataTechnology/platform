// Fleet report + decision lanes on-finished hook.
//
// Extracted verbatim from server.js so tests attach the SAME function the
// server registers at boot (no test-side hook copy that could drift from
// production). Two lanes ride one engine finish callback:
//   1. derived report: a finished a2a fleet fire cannot self-report (the remote
//      agent cannot call this cell's tools) — its outcome becomes a derived,
//      honestly-badged execution-summary report row.
//   2. decision delivery: a DONE fleet turn (cadence fire or execute-now manual
//      task) delivers this post's resolved decisions — idempotent, capped per
//      turn, oldest resolution first. Failed turns deliver nothing (the context
//      never reached the model). Which turns count as delivery turns is decided
//      by turnDeliversDecisions (edge turns / unknown modes do not mark).
//
// engine: task-engine facade exposing `addOnFinished(fn)`.
// db:      fleet database (createFleetDatabase) exposing appendReport / markDelivered.

import { derivedReportFromTask } from "./fleet-reports.js";
import { turnDeliversDecisions } from "./fleet-decisions.js";
import { deliverMemberNotification } from "./member-notify.js";

export function attachFleetOnFinished(engine, db) {
  engine.addOnFinished((task) => {
    try {
      const derived = derivedReportFromTask(task);
      if (derived) db.appendReport(derived);
    } catch (e) {
      console.warn(`[fleets] derived report failed for ${task?.id}: ${e.message}`);
    }
    try {
      if (task?.state === "done") {
        const memberId = task.sourceTag?.memberId ?? task.origin?.fleet?.memberId ?? null;
        if (memberId && turnDeliversDecisions(task)) {
          db.markDelivered(memberId, { sessionId: task.sessionId ?? null });
        }
      }
    } catch (e) {
      console.warn(`[fleets] decision delivery marking failed for ${task?.id}: ${e.message}`);
    }
    // 逐岗消息通知（team-builder us-tb-member-notify-choice）：岗位声明了
    // member.notification 时，done 产出 / failed 异常按声明渠道通知声明的
    // 收件人。未声明岗位零副作用；失败只记日志，不反过来影响任务收尾。
    try {
      const memberId = task?.sourceTag?.memberId ?? task?.origin?.fleet?.memberId ?? null;
      const type = task?.state === "failed" ? "exception" : task?.state === "done" ? "output" : null;
      if (memberId && type && typeof db.getMember === "function" && typeof db.getFleet === "function") {
        const member = db.getMember(memberId);
        if (member?.notification) {
          const fleet = db.getFleet(member.fleetId);
          if (fleet) {
            const summary = typeof task?.summary === "string" && task.summary
              ? task.summary
              : typeof task?.error === "string" && task.error
                ? task.error
                : typeof task?.result === "string" && task.result
                  ? task.result
                  : "";
            Promise.resolve(deliverMemberNotification({
              fleet,
              member,
              type,
              body: summary,
              ref: { kind: "fleet-task", taskId: task?.id ?? null },
            })).catch((err) => {
              console.warn(`[fleets] member notification failed for ${task?.id}: ${err?.message ?? err}`);
            });
          }
        }
      }
    } catch (e) {
      console.warn(`[fleets] member notification hook failed for ${task?.id}: ${e.message}`);
    }
  });
}
