import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TOOL_RISK_BY_SERVER } from "../lib/wire-tool-risk.js";
import {
  ERP_LEDGER_SERVER,
  ErpReadonlyAccessError,
  READONLY_CREDENTIAL_FAQ,
  READONLY_CREDENTIAL_KIND,
  READONLY_FORBIDDEN_CODE,
  READONLY_FORBIDDEN_HTTP_STATUS,
  READONLY_SCOPE,
  READWRITE_CREDENTIAL_KIND,
  WRITE_SCOPE,
  attemptLedgerWriteWithCredential,
  authorizeLedgerToolCall,
  buildErpReadonlyToolSurface,
  callLedgerQueryBalance,
  classifyLedgerToolAccess,
  normalizeReadonlyCredential,
  snapshotReadonlyLedgerStore,
} from "../lib/erp-readonly-agent-access.js";

const loadJson = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), "utf8"));
const fixture = () => loadJson("test/fixtures/erp/readonly-agent-access.json");

function actualSurface() {
  const annotations = loadJson("market-annotations.json");
  return buildErpReadonlyToolSurface({
    risks: TOOL_RISK_BY_SERVER?.[ERP_LEDGER_SERVER] ?? {},
    annotationTools: annotations?.entries?.[ERP_LEDGER_SERVER]?.annotation?.tools ?? {},
  });
}

function risksOfActual() {
  return TOOL_RISK_BY_SERVER?.[ERP_LEDGER_SERVER] ?? {};
}

function acmeStore() {
  const f = fixture();
  return { tenants: { [f.ledger.tenant]: structuredClone(f.ledger) } };
}

const expectCode = (fn, code) => {
  assert.throws(fn, (err) => err instanceof ErpReadonlyAccessError && err.code === code);
};

test("只读凭据口径与 domains.json faq 第一条 / example_exchange(2026-11-30) 登记一致", () => {
  const dom = loadJson("web/public/domains.json");
  const erp = (dom.domains ?? []).find((d) => d?.id === "erp");
  assert.ok(erp, "domains.json 缺 erp 域条目");
  const faq0 = erp.dossier?.faq?.[0];
  assert.ok(faq0, "erp dossier.faq 缺第一条");
  assert.equal(faq0.q_zh, READONLY_CREDENTIAL_FAQ.q_zh);
  assert.equal(faq0.q_en, READONLY_CREDENTIAL_FAQ.q_en);
  assert.equal(faq0.a_zh, "账本 MCP 的只读凭据；演示账号已配好");
  assert.equal(faq0.a_en, "A read-only ledger MCP credential; the demo account is configured");
  assert.equal(READONLY_CREDENTIAL_FAQ.a_zh, faq0.a_zh);
  assert.equal(READONLY_CREDENTIAL_FAQ.a_en, faq0.a_en);

  const ex = erp.dossier?.example_exchange ?? {};
  assert.equal(ex.as_of, "2026-11-30");
  assert.match(String(ex.source ?? ""), /fd-erp-ledger-mcp/);
  const agentTurn = (ex.turns ?? []).find((t) => t?.role === "agent");
  assert.ok(agentTurn, "example_exchange 缺 agent 回合");
  assert.match(String(agentTurn.zh), /acme 租户/);
  assert.match(String(agentTurn.zh), /1300 借 50 \/ 贷 50 \/ 余额 0（2 笔）/);
  assert.match(String(agentTurn.zh), /4000 同/);
  assert.match(String(agentTurn.zh), /额度 100,000，AR 0，占用 7\.50，可用 99,992\.50/);
  assert.match(String(agentTurn.en), /1300 debit 50 \/ credit 50 \/ balance 0 \(2 entries\)/);
  assert.match(String(agentTurn.en), /Limit 100,000, AR 0, reserved 7\.50, available 99,992\.50/);

  const sample = JSON.parse(erp.demo?.sample?.body ?? "{}");
  assert.equal(sample.tenant, "acme");
  const f = fixture();
  const credit = sample.credit ?? {};
  for (const key of ["limit", "ar_balance", "reserved", "available"]) {
    assert.equal(credit[key], f.expected_credit[key], `demo.sample credit.${key}`);
  }
  assert.match(String(agentTurn.en), /Tenant acme: 1300 debit 50/);
  assert.deepEqual(
    sample.credit,
    { limit: "100000", ar_balance: "0", reserved: "7.50", available: "99992.50" },
  );

  const catalog = loadJson("market-catalog.json");
  const entry = catalog.mcpServers.find((m) => m?.name === ERP_LEDGER_SERVER);
  assert.ok(entry, "market-catalog.json 缺 fd-erp-ledger-mcp");
  assert.match(String(entry.description ?? ""), /写路径只出 proposal，确认门唯一落账/);
  assert.match(String(entry.description ?? ""), /借贷必平由数据库约束强制/);
  assert.match(String(entry.description ?? ""), /已落账分录 append-only（更正走冲正）/);
});

test("实际工具面：37 个工具、query_balance=read 且契约声明 READ；17 个只读工具 / 20 个写工具", () => {
  const annotations = loadJson("market-annotations.json");
  const annEntry = annotations?.entries?.[ERP_LEDGER_SERVER]?.annotation;
  const surface = buildErpReadonlyToolSurface({
    risks: risksOfActual(),
    annotationTools: annEntry?.tools ?? {},
  });
  assert.equal(surface.server, ERP_LEDGER_SERVER);
  assert.equal(surface.toolCount, 37);
  assert.equal(surface.counts.read, 17);
  assert.equal(surface.counts.write, 20);
  assert.equal(surface.readTools.length + surface.writeTools.length, 37);
  assert.equal(surface.queryBalance.tool, "query_balance");
  assert.equal(surface.queryBalance.risk, "read");
  assert.equal(surface.queryBalance.access, "read");
  assert.match(
    surface.queryBalance.brief,
    /^query_balance: READ — balances by account and currency, deterministically recomputed from journal_entries/,
  );
  for (const name of ["query_balance", "query_credit", "query_entries", "get_recon_report", "query_events", "list_posting_gaps"]) {
    assert.ok(surface.readTools.includes(name), `readTools 缺 ${name}`);
  }
  for (const name of ["post_event", "submit_proposal", "confirm_proposal", "decide_event", "reverse_fee", "reopen_period"]) {
    assert.ok(surface.writeTools.includes(name), `writeTools 缺 ${name}`);
  }
  assert.equal(surface.writeRisks.confirm_proposal, "destructive");
  assert.equal(surface.writeRisks.post_event, "write");
  // 工具面里没有直接改分录 / 直写账本的旁路工具：写路径只出 proposal + 确认门。
  const bypass = surface.tools.filter((name) =>
    /^(post|create|insert|write|put|update|delete)_.*(journal|entry|entries)$/.test(name),
  );
  assert.deepEqual(bypass, []);

  // 契约面漂移 / 缺失 fail-closed
  const tools = annEntry?.tools ?? {};
  const drifted = { ...tools, ghost_tool: { canonical: { brief: "ghost_tool: READ" } } };
  expectCode(
    () => buildErpReadonlyToolSurface({ risks: risksOfActual(), annotationTools: drifted }),
    "TOOL_SURFACE_MISMATCH",
  );
  expectCode(() => buildErpReadonlyToolSurface({ risks: {}, annotationTools: tools }), "TOOL_SURFACE_MISSING");
  expectCode(() => buildErpReadonlyToolSurface({ risks: risksOfActual(), annotationTools: {} }), "TOOL_SURFACE_MISSING");
  const flipped = { ...risksOfActual(), query_balance: "write" };
  expectCode(() => buildErpReadonlyToolSurface({ risks: flipped, annotationTools: tools }), "TOOL_CONTRACT_DRIFT");
});

test("normalizeReadonlyCredential：只读凭据只授 ledger:read；夹带写/通配 scope fail-closed", () => {
  const f = fixture();
  const cred = normalizeReadonlyCredential(f.demo_account.credential);
  assert.equal(cred.id, "demo-acme-readonly");
  assert.equal(cred.tenant, "acme");
  assert.equal(cred.kind, READONLY_CREDENTIAL_KIND);
  assert.deepEqual(cred.scopes, [READONLY_SCOPE]);
  assert.equal(cred.isReadOnly, true);
  assert.equal(cred.canRead, true);
  assert.equal(cred.canWrite, false);
  assert.equal(cred.scopes.includes(WRITE_SCOPE), false);

  for (const bad of [
    { ...f.demo_account.credential, scopes: ["ledger:read", "ledger:write"] },
    { ...f.demo_account.credential, scopes: ["ledger:write"] },
    { ...f.demo_account.credential, scopes: ["*"] },
    { ...f.demo_account.credential, scopes: ["ledger:*"] },
    { ...f.demo_account.credential, scopes: [] },
    { ...f.demo_account.credential, id: "" },
    { ...f.demo_account.credential, tenant: " " },
    { ...f.demo_account.credential, kind: "admin" },
    null,
    "demo-acme-readonly",
  ]) {
    expectCode(() => normalizeReadonlyCredential(bad), "INVALID_CREDENTIAL");
  }

  const rw = normalizeReadonlyCredential({
    id: "rw-sanity",
    tenant: "acme",
    kind: READWRITE_CREDENTIAL_KIND,
    scopes: ["ledger:read", "ledger:write"],
  });
  assert.equal(rw.isReadOnly, false);
  assert.equal(rw.canRead, true);
  assert.equal(rw.canWrite, true);
});

test("只读凭据：全部 17 个只读工具放行（不要求写权限），全部 20 个写工具 403 拒绝", () => {
  const f = fixture();
  const cred = f.demo_account.credential;
  const risks = risksOfActual();
  const surface = actualSurface();

  for (const tool of surface.readTools) {
    const d = authorizeLedgerToolCall({ credential: cred, tool, risks });
    assert.equal(d.decision, "allowed", tool);
    assert.equal(d.allowed, true, tool);
    assert.equal(d.rejected, false, tool);
    assert.equal(d.httpStatus, 200, tool);
    assert.equal(d.access, "read", tool);
    assert.equal(d.requiresWritePermission, false, `${tool} 不应要求写权限`);
    assert.deepEqual(d.requiredScopes, [READONLY_SCOPE], tool);
    assert.deepEqual(d.credentialScopes, [READONLY_SCOPE], tool);
    assert.match(d.message, /不要求写权限/, tool);
  }

  for (const tool of surface.writeTools) {
    const d = authorizeLedgerToolCall({ credential: cred, tool, risks });
    assert.equal(d.decision, "rejected", tool);
    assert.equal(d.rejected, true, tool);
    assert.equal(d.allowed, false, tool);
    assert.equal(d.httpStatus, READONLY_FORBIDDEN_HTTP_STATUS, tool);
    assert.equal(d.httpStatus, 403, tool);
    assert.equal(d.code, READONLY_FORBIDDEN_CODE, tool);
    assert.equal(d.access, "write", tool);
    assert.equal(d.requiresWritePermission, true, tool);
    assert.deepEqual(d.requiredScopes, [WRITE_SCOPE], tool);
    assert.match(d.message, /明确拒绝/);
    assert.match(d.message, /只读凭据/);
    assert.match(d.message, /没有写权限/);
    assert.match(d.message, /403/);
    assert.match(d.message, /账簿数据保持不变/);
  }

  // 可写凭据才放行写工具（拒绝来自只读 scope，不是一刀切拒绝）
  const writable = {
    id: "rw-sanity",
    tenant: "acme",
    kind: READWRITE_CREDENTIAL_KIND,
    scopes: ["ledger:read", "ledger:write"],
  };
  for (const tool of ["confirm_proposal", "post_event", "decide_event"]) {
    const d = authorizeLedgerToolCall({ credential: writable, tool, risks });
    assert.equal(d.allowed, true, tool);
    assert.equal(d.requiresWritePermission, true, tool);
    assert.deepEqual(d.requiredScopes, [WRITE_SCOPE], tool);
  }

  // 缺只读 scope 的写凭据连 query_balance 也不放行
  const noRead = authorizeLedgerToolCall({
    credential: { id: "write-only", tenant: "acme", kind: READWRITE_CREDENTIAL_KIND, scopes: ["ledger:write"] },
    tool: "query_balance",
    risks,
  });
  assert.equal(noRead.rejected, true);
  assert.equal(noRead.code, "READ_SCOPE_REQUIRED");
  assert.equal(noRead.httpStatus, 403);

  // 未知工具 fail-closed
  expectCode(() => classifyLedgerToolAccess("ghost_tool", risks), "UNKNOWN_TOOL");
  expectCode(() => authorizeLedgerToolCall({ credential: cred, tool: "ghost_tool", risks }), "UNKNOWN_TOOL");
});

test("只读凭据调 query_balance：返回 acme 余额读数（= example_exchange 2026-11-30），不要求写权限、账本不变", () => {
  const f = fixture();
  const cred = f.demo_account.credential;
  const risks = risksOfActual();
  const store = acmeStore();
  const before = JSON.stringify(store);

  const res = callLedgerQueryBalance({ credential: cred, store, risks });
  assert.equal(res.ok, true);
  assert.equal(res.decision, "allowed");
  assert.equal(res.allowed, true);
  assert.equal(res.httpStatus, 200);
  assert.equal(res.tool, "query_balance");
  assert.equal(res.access, "read");
  assert.equal(res.risk, "read");
  assert.equal(res.tenant, "acme");
  assert.equal(res.credentialId, "demo-acme-readonly");
  assert.equal(res.credentialKind, "read-only");
  assert.equal(res.requiresWritePermission, false);
  assert.deepEqual(res.requiredScopes, [READONLY_SCOPE]);
  assert.deepEqual(res.requiredScopes.includes(WRITE_SCOPE), false);
  assert.deepEqual(res.credentialScopes, [READONLY_SCOPE]);
  assert.equal(res.balanceSource, "recomputed_from_journal_entries");
  assert.equal(res.rowsReturned, 2);
  assert.deepEqual(res.balances, f.expected_query_balance.balances);
  assert.deepEqual(res.balances, [
    { account_code: "1300", debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 },
    { account_code: "4000", debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 },
  ]);
  assert.equal(res.ledgerUnchanged, true);
  assert.equal(res.entriesAdded, 0);
  assert.equal(res.sideEffects, false);
  assert.equal(JSON.stringify(store), before, "query_balance 改动账本");

  // 可脚本化：同一凭据重复调用结果逐字节一致
  const again = callLedgerQueryBalance({ credential: cred, store, risks });
  assert.equal(JSON.stringify(again), JSON.stringify(res));
  assert.equal(JSON.stringify(store), before);

  // 凭据租户不在账本环境 / 非法 store / 非法账本 fail-closed
  expectCode(
    () =>
      callLedgerQueryBalance({
        credential: { ...cred, tenant: "ghost" },
        store,
        risks,
      }),
    "UNKNOWN_TENANT",
  );
  expectCode(() => callLedgerQueryBalance({ credential: cred, store: {}, risks }), "INVALID_STORE");
  expectCode(
    () => callLedgerQueryBalance({ credential: cred, store: { tenants: { acme: { entries: "bad" } } }, risks }),
    "INVALID_LEDGER",
  );
});

test("同一只读凭据尝试过账/修改分录：全部写尝试 403 拒绝且账簿逐字节不变、无新分录", () => {
  const f = fixture();
  const cred = f.demo_account.credential;
  const risks = risksOfActual();
  const store = acmeStore();
  const beforeJson = JSON.stringify(store);
  const beforeSnapshot = snapshotReadonlyLedgerStore(store);
  const beforeEntries = JSON.stringify(store.tenants.acme.entries);

  assert.ok(f.write_attempts.length >= 10, "写尝试样本需覆盖代表性写工具");
  const attemptedTools = new Set();
  for (const wr of f.write_attempts) {
    assert.notEqual(risks[wr.tool], "read", `${wr.tool} 不应是只读工具`);
    const d = attemptLedgerWriteWithCredential({ credential: cred, store, risks, tool: wr.tool, request: wr });
    assert.equal(d.rejected, true, wr.id);
    assert.equal(d.decision, "rejected", wr.id);
    assert.equal(d.allowed, false, wr.id);
    assert.equal(d.httpStatus, f.expected_write_rejection.http_status, wr.id);
    assert.equal(d.httpStatus, 403, wr.id);
    assert.equal(d.code, f.expected_write_rejection.code, wr.id);
    assert.equal(d.code, READONLY_FORBIDDEN_CODE, wr.id);
    assert.equal(d.access, "write", wr.id);
    assert.deepEqual(d.requiredScopes, [WRITE_SCOPE], wr.id);
    assert.match(d.message, /只读凭据/, wr.id);
    assert.match(d.message, /写权限/, wr.id);
    assert.match(d.message, /403/, wr.id);
    assert.equal(d.requestId, wr.id);
    assert.equal(d.executed, false, wr.id);
    assert.deepEqual(d.generatedEntries, [], wr.id);
    assert.deepEqual(d.generatedArtifacts, [], wr.id);
    assert.equal(d.sideEffects, false, wr.id);
    assert.equal(d.ledgerUnchanged, true, wr.id);
    assert.equal(d.entriesAdded, 0, wr.id);
    const bc = d.balanceCheck;
    assert.ok(bc, `${wr.id} 缺拒绝前后账簿对照`);
    assert.equal(bc.balancesUnchanged, true, wr.id);
    assert.equal(bc.entriesUnchanged, true, wr.id);
    assert.equal(bc.entriesAdded, 0, wr.id);
    assert.equal(bc.entriesBefore, f.ledger.entries.length, wr.id);
    assert.equal(bc.entriesAfter, f.ledger.entries.length, wr.id);
    assert.deepEqual(bc.before, beforeSnapshot, wr.id);
    assert.deepEqual(bc.after, beforeSnapshot, wr.id);
    assert.equal(JSON.stringify(store), beforeJson, `${wr.id} 拒绝后账本被改动`);
    attemptedTools.add(wr.tool);
  }
  for (const tool of ["post_event", "confirm_proposal", "decide_event", "submit_proposal", "reverse_fee", "reopen_period"]) {
    assert.ok(attemptedTools.has(tool), `写尝试未覆盖 ${tool}`);
  }

  // 全部写工具逐一走同一拒绝口径（不是只挑样本）
  for (const tool of actualSurface().writeTools) {
    const d = attemptLedgerWriteWithCredential({ credential: cred, store, risks, tool, request: { id: `all-${tool}` } });
    assert.equal(d.rejected, true, tool);
    assert.equal(d.httpStatus, 403, tool);
    assert.equal(d.code, READONLY_FORBIDDEN_CODE, tool);
    assert.equal(JSON.stringify(store), beforeJson, `${tool} 拒绝后账本被改动`);
  }

  assert.deepEqual(snapshotReadonlyLedgerStore(store), beforeSnapshot);
  assert.equal(JSON.stringify(store.tenants.acme.entries), beforeEntries);

  // 可写凭据才放行写工具；本口径器不执行真实写入
  const writable = {
    id: "rw-sanity",
    tenant: "acme",
    kind: READWRITE_CREDENTIAL_KIND,
    scopes: ["ledger:read", "ledger:write"],
  };
  const allowed = attemptLedgerWriteWithCredential({
    credential: writable,
    store,
    risks,
    tool: "confirm_proposal",
    request: { id: "rw-1" },
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.executed, false);
  assert.equal(JSON.stringify(store), beforeJson);
});

test("snapshotReadonlyLedgerStore：重算科目余额快照并记录分录摘要；非法形状 fail-closed", () => {
  const store = acmeStore();
  const snap = snapshotReadonlyLedgerStore(store);
  assert.equal(snap.totalEntries, 2);
  assert.equal(snap.tenants.acme.entryCount, 2);
  assert.match(snap.tenants.acme.entriesDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(snap.tenants.acme.balances, [
    { account_code: "1300", debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 },
    { account_code: "4000", debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 },
  ]);
  // 只读：不改 store
  assert.equal(snapshotReadonlyLedgerStore(store).tenants.acme.entriesDigest, snap.tenants.acme.entriesDigest);

  expectCode(() => snapshotReadonlyLedgerStore(null), "INVALID_STORE");
  expectCode(() => snapshotReadonlyLedgerStore({ tenants: {} }), "INVALID_STORE");
  expectCode(() => snapshotReadonlyLedgerStore({ tenants: { acme: { entries: "bad" } } }), "INVALID_LEDGER");
  assert.throws(() =>
    snapshotReadonlyLedgerStore({
      tenants: {
        acme: {
          entries: [
            {
              id: "BAD-1",
              date: "2026-11-30",
              lines: [
                { accountCode: "1300", direction: "debit", amount: "100.00" },
                { accountCode: "4000", direction: "credit", amount: "90.00" },
              ],
            },
          ],
        },
      },
    }),
  );
});

test("fixture 如实标注：仓内判据样本、本地真跑回执非生产线上、story 保持 draft", () => {
  const f = fixture();
  const note = String(f.source?.fixture_note ?? "");
  assert.match(note, /不是线上/);
  assert.match(note, /实测回执/);
  assert.match(note, /保持 draft/);
  assert.match(note, /local-real-run/);
  assert.match(String(f.source?.readonly_receipt ?? ""), /receipts\/acme-readonly-access-2026-12-29\.json/);
  assert.match(String(f.source?.readonly_receipt ?? ""), /WRITE_SCOPE_REQUIRED/);
  assert.equal(f.expected_write_rejection.http_status, 403);
  assert.equal(f.expected_write_rejection.code, "READONLY_CREDENTIAL_FORBIDDEN");
  assert.equal(f.expected_write_rejection.required_scope, "ledger:write");
  assert.equal(f.expected_write_rejection.ledger_must_be_unchanged, true);
  assert.equal(f.demo_account.credential.kind, "read-only");
  assert.deepEqual(f.demo_account.credential.scopes, ["ledger:read"]);
  assert.equal(f.demo_account.tenant, "acme");
  assert.equal(f.expected_query_balance.tenant, "acme");
});