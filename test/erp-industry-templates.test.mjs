import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ErpTemplateInitError,
  UNIVERSAL_ACCOUNTS,
  UNIVERSAL_PRESET_VERSION,
  buildTemplateChart,
  initializeTenantFromTemplate,
  postFirstEntry,
} from "../lib/erp-industry-templates.js";
import {
  ErpTemplateSwitchError,
  initializeTenantFromTemplate as initFromSwitch,
  queryTenantBalances,
} from "../lib/erp-template-switch.js";
import { ACTIONS, INDUSTRY_TEMPLATES } from "../lib/erp-three-way-match.js";

const fixture = () =>
  JSON.parse(readFileSync(new URL("./fixtures/erp/industry-template-init.json", import.meta.url), "utf8"));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_REL = "receipts/new-tenant-template-init-2026-12-29.json";
// 归档后回执搬到 openspec/changes/archive/<date>-erp-industry-templates-evidence/；
// 先看 active 路径，再用 archive 目录，归档前后都可复跑。
const receiptFile = () => {
  const active = path.join(ROOT, "openspec/changes/erp-industry-templates-evidence", RECEIPT_REL);
  if (existsSync(active)) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec/changes/archive")).find((n) =>
      n.endsWith("-erp-industry-templates-evidence"),
    );
    if (dir) return path.join(ROOT, "openspec/changes/archive", dir, RECEIPT_REL);
  } catch {
    /* archive dir not present yet */
  }
  return active;
};
const receipt = () => JSON.parse(readFileSync(receiptFile(), "utf8"));
const clone = (value) => JSON.parse(JSON.stringify(value));

const expectInitCode = (fn, code) => {
  assert.throws(fn, (err) => err instanceof ErpTemplateSwitchError && err.code === code);
};
const expectFirstEntryCode = (fn, code) => {
  assert.throws(fn, (err) => err instanceof ErpTemplateInitError && err.code === code);
};

const initAll = (f) => {
  const store = { tenants: {} };
  for (const spec of f.new_tenants) {
    initializeTenantFromTemplate(store, spec.tenant, spec.template, { initializedAt: f.initialized_at });
  }
  return store;
};

const assertTemplateTenant = (tenant, spec, exp, f) => {
  const tpl = INDUSTRY_TEMPLATES[spec.template];
  assert.equal(tenant.id, spec.tenant);
  assert.equal(tenant.template, spec.template);
  assert.equal(tenant.templateLabel, exp.template_label);
  assert.equal(tenant.templateLabel, spec.template_label);
  assert.equal(tenant.templateLabel, tpl.label);
  assert.equal(tenant.templateVersion, exp.template_version);
  assert.equal(tenant.templateVersion, spec.template_version);
  assert.equal(tenant.templateVersion, tpl.version);
  assert.equal(tenant.initializedAt, f.initialized_at);
  assert.equal(tenant.status, "template_initialized");

  // 科目表按模板生成（逐项等于模板科目，含名称与映射目标）
  assert.deepEqual(tenant.chartOfAccounts, tpl.accounts.map((a) => ({ ...a })));
  assert.deepEqual(
    tenant.chartOfAccounts.map((a) => a.code),
    exp.account_codes,
  );
  for (const account of tenant.chartOfAccounts) {
    assert.ok(
      UNIVERSAL_ACCOUNTS.some((u) => u.code === account.maps_to),
      `${spec.template} 科目 ${account.code} maps_to=${account.maps_to} 不在内核通用科目最小集 ${UNIVERSAL_PRESET_VERSION}`,
    );
  }

  // 科目映射逐项按模板生成
  assert.deepEqual(tenant.accountMapping, buildTemplateChart(spec.template).mapping);
  assert.equal(tenant.accountMapping.length, tpl.accounts.length);
  assert.deepEqual(tenant.accountMapping.map((m) => [m.code, m.maps_to]), tpl.accounts.map((a) => [a.code, a.maps_to]));

  // 过账规则 4 动作按模板生成：借贷科目在分科目表内，映射目标等于科目映射
  assert.deepEqual(Object.keys(tenant.postingRules).sort(), [...ACTIONS].sort());
  const byCode = new Map(tenant.chartOfAccounts.map((a) => [a.code, a]));
  for (const action of ACTIONS) {
    const rule = tenant.postingRules[action];
    const expected = exp.posting_rules[action];
    const tplRule = tpl.postingRules[action];
    assert.equal(rule.debit, expected.debit, `${spec.template}.${action}.debit`);
    assert.equal(rule.credit, expected.credit, `${spec.template}.${action}.credit`);
    assert.equal(rule.debit, tplRule.debit);
    assert.equal(rule.credit, tplRule.credit);
    assert.equal(byCode.get(rule.debit)?.maps_to, expected.debit_maps_to);
    assert.equal(byCode.get(rule.credit)?.maps_to, expected.credit_maps_to);
  }
};

test("acc-erp-5 三套行业模板各自初始化一个新租户：科目表/映射/过账规则按模板生成，回执带日期 2026-12-29", () => {
  const f = fixture();
  assert.equal(initializeTenantFromTemplate, initFromSwitch);
  assert.equal(UNIVERSAL_PRESET_VERSION, f.universal_preset_version);
  assert.deepEqual(UNIVERSAL_ACCOUNTS, f.universal_accounts);

  const store = { tenants: { legacy: { entries: [], note: "existing tenant untouched" } } };
  const legacyBefore = JSON.stringify(store.tenants.legacy);
  assert.equal(f.new_tenants.length, 3);
  assert.deepEqual(
    f.new_tenants.map((t) => t.template).sort(),
    ["crossborder", "restaurant", "warehousing"],
  );

  for (const spec of f.new_tenants) {
    const exp = f.expected[spec.template];
    const result = initializeTenantFromTemplate(store, spec.tenant, spec.template, { initializedAt: f.initialized_at });
    assert.equal(result.schema, "erp-industry-template-init/v1");
    assert.equal(result.tenant, store.tenants[spec.tenant]);
    assertTemplateTenant(result.tenant, spec, exp, f);

    const r = result.receipt;
    assert.equal(r.schema, "erp-industry-template-init-receipt/v1");
    assert.equal(r.tenant, spec.tenant);
    assert.equal(r.template, spec.template);
    assert.equal(r.initializedAt, f.initialized_at);
    assert.equal(r.dated, true);
    assert.equal(r.receiptId, `template-init:${spec.tenant}:${spec.template}@${exp.template_version}:${f.initialized_at}`);
    assert.ok(r.receiptId.includes(f.initialized_at));
    assert.equal(r.accountsCount, 8);
    assert.equal(r.mappingCount, 8);
    assert.equal(r.postingRulesCount, 4);
    assert.match(r.chartDigest, /^[0-9a-f]{64}$/);
    assert.match(r.receiptDigest, /^[0-9a-f]{64}$/);
  }

  // 新租户各自独立一格；既有租户逐字节不变
  assert.deepEqual(Object.keys(store.tenants).sort(), ["legacy", "newco_crossborder", "newco_restaurant", "newco_warehousing"]);
  assert.equal(JSON.stringify(store.tenants.legacy), legacyBefore);
});

test("acc-erp-5 首笔过账按模板规则落科目并 append-only 追加，余额按分录重算与 fixture 一致", () => {
  const f = fixture();
  const store = initAll(f);

  for (const spec of f.new_tenants) {
    const exp = f.expected[spec.template];
    const event = f.first_entries[spec.template];
    const beforeEntries = clone(store.tenants[spec.tenant].entries ?? []);
    const result = postFirstEntry(store, spec.tenant, event);

    assert.equal(result.schema, "erp-industry-template-first-posting/v1");
    assert.equal(result.tenant, spec.tenant);
    assert.equal(result.template, spec.template);
    assert.equal(result.templateLabel, exp.template_label);
    assert.equal(result.action, event.action);
    assert.equal(result.balanced, true);

    const entry = result.entry;
    assert.equal(entry.id, exp.first_posting.entry_id);
    assert.equal(entry.id, `${spec.tenant}:${event.action}:${event.ref}`);
    assert.equal(entry.action, event.action);
    assert.equal(entry.template, spec.template);
    assert.equal(entry.date, event.occurredAt);
    assert.equal(entry.date, f.initialized_at);
    assert.equal(entry.ref, event.ref);
    assert.equal(entry.source, `template-init:${spec.template}`);
    assert.equal(entry.reversalOf, null);

    // 首笔过账按模板规则落科目：借/贷科目、映射目标、金额与币种
    assert.equal(entry.lines.length, 2);
    const [debitLine, creditLine] = entry.lines;
    assert.deepEqual(debitLine, {
      accountCode: exp.first_posting.debit,
      direction: "debit",
      amount: exp.first_posting.amount,
      currency: exp.first_posting.currency,
    });
    assert.deepEqual(creditLine, {
      accountCode: exp.first_posting.credit,
      direction: "credit",
      amount: exp.first_posting.amount,
      currency: exp.first_posting.currency,
    });
    const tplAccount = INDUSTRY_TEMPLATES[spec.template].accounts.find((a) => a.code === exp.first_posting.debit);
    assert.equal(tplAccount.maps_to, exp.first_posting.debit_maps_to);
    const tplCredit = INDUSTRY_TEMPLATES[spec.template].accounts.find((a) => a.code === exp.first_posting.credit);
    assert.equal(tplCredit.maps_to, exp.first_posting.credit_maps_to);

    // append-only：只追加一笔，旧分录（若有）不被改写
    assert.deepEqual(store.tenants[spec.tenant].entries.slice(0, beforeEntries.length), beforeEntries);
    assert.equal(store.tenants[spec.tenant].entries.length, beforeEntries.length + 1);
    assert.deepEqual(store.tenants[spec.tenant].entries.at(-1), entry);

    // 余额由已入账分录确定性重算：逐字段等于 fixture 预期，全账借贷自洽
    const balances = queryTenantBalances(store, spec.tenant);
    assert.equal(balances.schema, "erp-tenant-balance-query/v1");
    assert.equal(balances.entryCount, 1);
    assert.deepEqual(balances.balances, exp.balances);
    assert.deepEqual(balances.totals, exp.totals);
    assert.equal(balances.balanced, true);
  }

  // 三套模板首笔过账互不串账：每个租户各自只有本模板科目的余额
  for (const spec of f.new_tenants) {
    const exp = f.expected[spec.template];
    assert.deepEqual(
      queryTenantBalances(store, spec.tenant).balances.map((b) => b.account_code),
      exp.balances.map((b) => b.account_code),
    );
  }
});

test("2026-12-29 本地真跑回执（local-real-run）与模板/fixture 同源对账：真实 pack + 真实内核 + 真实 PostgreSQL 临时库", { skip: !existsSync(receiptFile()) && "openspec/changes receipts excluded from public snapshot" }, () => {
  const f = fixture();
  const rec = receipt();
  assert.equal(rec.schema, "erp-industry-template-init-local-run-receipt/v1");
  assert.equal(rec.story, "us-erp-industry-templates");
  assert.deepEqual(rec.scenarios, ["acc-erp-5"]);
  assert.equal(rec.dated, true);
  assert.equal(rec.receipt_date, "2026-12-29");
  assert.equal(rec.receipt_date, f.initialized_at);
  assert.equal(rec.initialized_at, f.initialized_at);
  assert.equal(rec.receipt_id, "industry-template-init:local-real-run:2026-12-29:34e8e40:20edf96");
  assert.match(rec.captured_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/);

  const prov = rec.provenance;
  assert.equal(prov.kind, "local-real-run");
  for (const token of [
    "fd-erp-vertical-templates",
    "fd-erp-ledger-mcp",
    "PostgreSQL",
    "不是生产线上调用回执",
    "load_mapping_pack",
    "seed_universal_accounts",
    "submit_proposal",
    "confirm_proposal",
  ]) {
    assert.ok(String(prov.note).includes(token), `回执 provenance.note 缺 ${token}`);
  }
  assert.match(prov.templates_commit, /^[0-9a-f]{40}$/);
  assert.match(prov.ledger_commit, /^[0-9a-f]{40}$/);
  assert.ok(f.source.templates_source.includes(prov.templates_commit), "fixture.templates_source 与回执 templates_commit 不同源");
  assert.ok(f.source.universal_preset_source.includes(prov.ledger_commit), "fixture.universal_preset_source 与回执 ledger_commit 不同源");
  for (const token of ["不是线上", "实测回执", "保持 draft", "local-real-run"]) {
    assert.ok(f.source.fixture_note.includes(token), `fixture.source.fixture_note 缺如实标注「${token}」`);
  }

  // 真实内核 seed 出的通用科目最小集 v1 = fixture = 仓内口径器
  assert.equal(rec.universal_preset_version, UNIVERSAL_PRESET_VERSION);
  const minimal = rec.universal_accounts_minimal_v1.map((a) => ({
    code: a.code,
    name: a.name,
    account_type: a.account_type,
  }));
  assert.deepEqual(minimal, f.universal_accounts);
  assert.deepEqual(minimal, UNIVERSAL_ACCOUNTS);
  assert.ok(rec.universal_accounts_minimal_v1.every((a) => a.preset_version === "v1"));
  assert.equal(rec.kernel_accounts_total, 33);

  for (const [key, ok] of Object.entries(rec.checks)) {
    assert.equal(ok, true, `回执 checks.${key}`);
  }
  assert.deepEqual(Object.keys(rec.templates).sort(), ["crossborder", "restaurant", "warehousing"]);

  for (const spec of f.new_tenants) {
    const exp = f.expected[spec.template];
    const tpl = INDUSTRY_TEMPLATES[spec.template];
    const event = f.first_entries[spec.template];
    const rt = rec.templates[spec.template];

    // 真实模板 pack：vertical/版本/8 个行业科目逐项等于模板源
    assert.equal(rt.tenant, spec.tenant);
    assert.equal(rt.vertical, exp.vertical);
    assert.equal(rt.vertical, tpl.vertical);
    assert.equal(rt.template_label, exp.template_label);
    assert.equal(rt.template_version, exp.template_version);
    assert.equal(rt.template_version, tpl.version);
    assert.equal(rt.mapping_pack_version, exp.template_version);
    assert.equal(rt.manifest_version, exp.manifest_version);
    assert.deepEqual(rt.industry_accounts, tpl.accounts.map((a) => ({ ...a })));

    // 真实内核：新租户 schema、真实 seed 通用科目、模板映射目标全在已 seed 科目内
    const kl = rt.kernel_layer;
    assert.equal(kl.schema, `tenant_${spec.tenant}`);
    assert.equal(kl.seeded, 33);
    assert.equal(kl.universal_present, 33);
    assert.equal(kl.preset_version, "v1");
    assert.equal(kl.accounts_count, kl.accounts_codes.length);
    assert.equal(kl.accounts_count, 33);
    assert.equal(kl.universal_table_rows, 33);
    assert.equal(kl.mapping_targets_present, true);
    const seeded = new Set(kl.accounts_codes);
    for (const a of tpl.accounts) assert.ok(seeded.has(a.maps_to), `内核未 seed 映射目标 ${a.maps_to}`);

    // 模板过账规则 4 动作 = fixture 预期 = 模板源（含映射）
    assert.deepEqual(Object.keys(rt.posting_rules).sort(), [...ACTIONS].sort());
    for (const action of ACTIONS) {
      const pr = rt.posting_rules[action];
      const expected = exp.posting_rules[action];
      assert.equal(pr.debit, expected.debit);
      assert.equal(pr.credit, expected.credit);
      assert.equal(pr.debit_maps_to, expected.debit_maps_to);
      assert.equal(pr.credit_maps_to, expected.credit_maps_to);
      assert.equal(pr.memo, tpl.postingRules[action].memo);
    }

    // 真实内核首笔过账（submit → confirm）：按模板规则映射到内核科目，两行平衡
    const fp = rt.first_posting;
    assert.equal(fp.action, event.action);
    assert.equal(fp.amount, exp.first_posting.amount);
    assert.equal(fp.currency, event.currency);
    assert.equal(fp.booked_on, event.occurredAt);
    assert.equal(fp.booked_on, f.initialized_at);
    assert.equal(fp.ref, event.ref);
    assert.equal(fp.stable_id, event.stable_id);
    assert.equal(fp.template_debit, exp.first_posting.debit);
    assert.equal(fp.template_credit, exp.first_posting.credit);
    assert.equal(fp.kernel_debit_account, exp.first_posting.debit_maps_to);
    assert.equal(fp.kernel_credit_account, exp.first_posting.credit_maps_to);
    assert.deepEqual(fp.submit, { ok: true, status: "pending", proposal_id: 1 });
    assert.deepEqual(fp.confirm, { ok: true, status: "confirmed", lines: 2, txn_recorded: true });
    assert.equal(fp.balanced, true);

    assert.equal(fp.journal_lines.length, 2);
    assert.deepEqual(fp.journal_lines, [
      { line_no: 1, account_code: fp.kernel_debit_account, direction: "debit", amount: "88.88", currency: "CNY" },
      { line_no: 2, account_code: fp.kernel_credit_account, direction: "credit", amount: "88.88", currency: "CNY" },
    ]);
    assert.deepEqual(fp.query_balance, [
      { account_code: fp.kernel_debit_account, debit: "88.88", credit: "0.00", balance: "88.88", entries: 1 },
      { account_code: fp.kernel_credit_account, debit: "0.00", credit: "88.88", balance: "-88.88", entries: 1 },
    ]);

    // 真实模板层 apply_mapping 呈现：两张模板科目（规则借/贷）各归其报表行，未映射余额为空
    const tp = fp.template_presentation;
    assert.equal(tp.vertical, exp.vertical);
    assert.equal(tp.mapping_version, exp.template_version);
    assert.deepEqual(tp.unmapped_balances, []);
    const byIndustry = new Map();
    for (const row of tp.rows) {
      for (const [code, meta] of Object.entries(row.industry_accounts ?? {})) {
        byIndustry.set(code, { row, meta });
      }
    }
    const debitMeta = byIndustry.get(exp.first_posting.debit);
    const creditMeta = byIndustry.get(exp.first_posting.credit);
    assert.ok(debitMeta, `模板呈现缺借方行业科目 ${exp.first_posting.debit}`);
    assert.ok(creditMeta, `模板呈现缺贷方行业科目 ${exp.first_posting.credit}`);
    assert.equal(debitMeta.meta.maps_to, exp.first_posting.debit_maps_to);
    assert.equal(creditMeta.meta.maps_to, exp.first_posting.credit_maps_to);
    assert.equal(Number(debitMeta.row.balance), 88.88);
    assert.equal(Number(creditMeta.row.balance), -88.88);
  }
});

test("新租户模板初始化 fail-closed：未知模板/已存在租户/缺日期/非法日期/非法 slug/非法币种，store 不变", () => {
  const f = fixture();
  const store = { tenants: {} };
  initializeTenantFromTemplate(store, "existing_co", "crossborder", { initializedAt: f.initialized_at });
  const before = JSON.stringify(store);

  expectInitCode(() => initializeTenantFromTemplate(store, "newco_bad", "retail", { initializedAt: f.initialized_at }), "UNKNOWN_TEMPLATE");
  expectInitCode(() => initializeTenantFromTemplate(store, "existing_co", "restaurant", { initializedAt: f.initialized_at }), "TENANT_EXISTS");
  expectInitCode(() => initializeTenantFromTemplate(store, "newco_bad", "crossborder", {}), "INITIALIZED_AT_REQUIRED");
  expectInitCode(() => initializeTenantFromTemplate(store, "newco_bad", "crossborder", { initializedAt: "2026-02-30" }), "INVALID_DATE");
  expectInitCode(() => initializeTenantFromTemplate(store, "newco_bad", "crossborder", { initializedAt: "2026/12/29" }), "INVALID_DATE");
  expectInitCode(() => initializeTenantFromTemplate(store, "Bad-Slug", "crossborder", { initializedAt: f.initialized_at }), "INVALID_TENANT");
  expectInitCode(
    () => initializeTenantFromTemplate(store, "newco_bad", "crossborder", { initializedAt: f.initialized_at, currency: "rmb" }),
    "INVALID_CURRENCY",
  );
  assert.equal(JSON.stringify(store), before);
  assert.deepEqual(Object.keys(store.tenants), ["existing_co"]);
});

test("首笔过账 fail-closed：未知租户/未模板初始化/缺日期/非法日期/未知动作/非法金额/重复分录，账本不变", () => {
  const f = fixture();
  const store = initAll(f);
  const spec = f.new_tenants[0];
  const event = f.first_entries[spec.template];
  store.tenants.plain = { entries: [] };
  const before = JSON.stringify(store);

  expectFirstEntryCode(() => postFirstEntry(null, spec.tenant, event), "INVALID_STORE");
  expectFirstEntryCode(() => postFirstEntry(store, "Bad-Slug", event), "INVALID_TENANT");
  expectFirstEntryCode(() => postFirstEntry(store, "missing_tenant", event), "UNKNOWN_TENANT");
  expectFirstEntryCode(() => postFirstEntry(store, "plain", event), "NOT_TEMPLATE_INITIALIZED");
  expectFirstEntryCode(() => postFirstEntry(store, spec.tenant, { ...event, occurredAt: undefined }), "OCCURRED_AT_REQUIRED");
  expectFirstEntryCode(() => postFirstEntry(store, spec.tenant, { ...event, occurredAt: "2026-02-30" }), "INVALID_DATE");
  expectFirstEntryCode(() => postFirstEntry(store, spec.tenant, { ...event, action: "refund.unknown" }), "UNKNOWN_ACTION");
  expectFirstEntryCode(() => postFirstEntry(store, spec.tenant, { ...event, amount: "-1.00" }), "INVALID_AMOUNT");
  expectFirstEntryCode(() => postFirstEntry(store, spec.tenant, { ...event, amount: "0" }), "INVALID_AMOUNT");
  assert.equal(JSON.stringify(store), before, "失败路径不得改动账本");

  // 首次过账成功；同一业务事件重复过账按重复分录 id 拒绝且账本不变
  postFirstEntry(store, spec.tenant, event);
  const afterFirst = JSON.stringify(store);
  expectFirstEntryCode(() => postFirstEntry(store, spec.tenant, event), "DUPLICATE_ENTRY_ID");
  assert.equal(JSON.stringify(store), afterFirst);
  assert.equal(store.tenants[spec.tenant].entries.length, 1);
});