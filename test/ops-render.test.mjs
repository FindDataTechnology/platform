// 运维读面的文本渲染断言：格式是「运维岗回答用户」的载体，必须可测，
// 否则表头/状态词/判据行会随改动漂移而没人发现。
import test from "node:test";
import assert from "node:assert/strict";
import { ago, renderNodes, renderVerdict, renderEvents, renderIdentities } from "../lib/ops-render.js";

const T0 = Date.UTC(2027, 0, 2, 12, 0, 0);

test("renderNodes：表头固定，四态与缺口直接落在行里", () => {
  const lines = renderNodes(
    {
      ok: true,
      data: [
        { nodeId: "mac-a", state: "online", lastHeartbeatAgoMs: 15_000, staleAfterMs: 180_000, lastEvent: null, evidenceGap: "online_without_events" },
        { nodeId: "win-b", state: "silent", lastHeartbeatAgoMs: 12 * 3_600_000, staleAfterMs: 180_000, lastEvent: null, evidenceGap: null },
        { nodeId: "mac-c", state: "reporting", lastHeartbeatAgoMs: null, lastEvent: { kind: "credential.revoke", at: T0 - 60_000 }, evidenceGap: "no_heartbeat_ledger" },
      ],
    },
    T0,
  );
  assert.equal(lines[0], "NODE\tSTATE\tSINCE\tLAST EVENT\tGAP");
  assert.match(lines[1], /^mac-a\tonline\t15s\t—\tonline_without_events$/);
  assert.match(lines[2], /^win-b\tsilent\t12\.0h\t—\t$/);
  assert.match(lines[3], /^mac-c\treporting\t—\tcredential\.revoke@1m\tno_heartbeat_ledger$/);
});

test("renderVerdict：不可读不画成 ok；判据行带出处与下一步", () => {
  assert.deepEqual(renderVerdict({ ok: false, code: "LEDGER_UNREADABLE", reason: "表缺失" }), ["不可读：表缺失"]);
  const lines = renderVerdict({
    ok: true,
    data: { level: "degraded", items: [{ id: "nodes-silent", level: "degraded", evidence: "6 台静默", action: "回放事件" }] },
  });
  assert.equal(lines[0], "LEVEL: degraded");
  assert.equal(lines[1], "  [degraded] nodes-silent: 6 台静默 → 回放事件");
});

test("renderEvents / renderIdentities：空要说明理由，不返回空数组冒充无事", () => {
  assert.deepEqual(renderEvents({ ok: true, empty: true, reason: "outsideWindow：早于保留期", data: [] }), ["空：outsideWindow：早于保留期"]);
  const ev = renderEvents({ ok: true, data: [{ at: T0, kind: "heartbeat", subject: null, payload: { load: 0.5 } }] });
  assert.match(ev[0], /^2027-01-02T12:00:00\.000Z {2}heartbeat/);
  assert.match(ev[0], /\{"load":0\.5\}$/);
  assert.equal(renderIdentities({ ok: true, empty: true, reason: "没有登记", data: [] })[0], "空：没有登记");
  assert.equal(ago(null), "—");
  assert.equal(ago(86_400_000 * 2), "2.0d");
});
