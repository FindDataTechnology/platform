// lib/employer-attestation.test.mjs —— career us-a-employer-attestation 验收
//
// acc-a-attest-1：合法主体标识 → 三源各自返回结果或明确「未查到」；劳动争议按
//                 案由+年份列出；薪资两口径分列。
// acc-a-attest-2：某源不可用 → 该源标 unavailable 并给降级路径；不以估算填充。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  EmployerAttestationError,
  LIMITATIONS,
  SCHEMA,
  SOURCE_SPECS,
  WAGE_CALIBERS,
  attestEmployer,
  buildJudgmentQuery,
  creditCodeCheckChar,
  parseAnchor,
  validateCreditCode,
} from "./employer-attestation.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "employer-attest.mjs");
const NOW = "2026-12-27T12:00:00.000Z";
const CODE = "91440300708461136T";
const LEGAL_NAME = "深圳市腾讯计算机系统有限公司";

function tmpDir(t, prefix = "employer-attest-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function successfulAdapters(overrides = {}) {
  return {
    business: async () => ({
      records: [
        {
          name: LEGAL_NAME,
          creditCode: CODE,
          legalRepresentative: "马化腾",
          registrationStatus: "存续",
          registeredCapital: "1000万元人民币",
          foundedAt: "1998-11-11",
          registrationAuthority: "深圳市市场监督管理局",
        },
      ],
    }),
    judgments: async () => ({
      count: 4,
      items: [
        {
          caseNo: "（2024）粤0305民初3号",
          title: "深圳市腾讯计算机系统有限公司与李某劳动合同纠纷",
          cause: "劳动合同纠纷",
          year: 2024,
          court: "深圳市南山区人民法院",
        },
        {
          caseNo: "（2025）粤0305民初1号",
          title: "深圳市腾讯计算机系统有限公司与张某劳动争议",
          cause: "劳动争议",
          year: 2025,
          court: "深圳市南山区人民法院",
        },
        {
          caseNo: "（2025）粤0305民初2号",
          title: "深圳市腾讯计算机系统有限公司与王某劳动争议",
          cause: "劳动争议",
          year: 2025,
          court: "深圳市南山区人民法院",
        },
        {
          caseNo: "（2023）粤0305民初9号",
          title: "深圳市腾讯计算机系统有限公司与某公司合同纠纷",
          cause: "合同纠纷",
          year: 2023,
          court: "深圳市南山区人民法院",
        },
      ],
    }),
    wages: async () => ({ province: "北京市", year: 2024, urban_unit: 224608, urban_on_post: null }),
    ...overrides,
  };
}

test("主体锚：合法信用代码/法律全称通过；品牌名与非法代码拒绝；检索式无空格", () => {
  assert.equal(creditCodeCheckChar(CODE.slice(0, 17)), "T");
  assert.deepEqual(validateCreditCode(CODE), { ok: true, value: CODE });
  assert.equal(validateCreditCode(`${CODE.slice(0, 17)}X`).ok, false);
  assert.deepEqual(parseAnchor(CODE), { kind: "credit_code", value: CODE });
  assert.deepEqual(parseAnchor("91440300708461136t"), { kind: "credit_code", value: CODE });
  assert.deepEqual(parseAnchor(LEGAL_NAME), { kind: "legal_name", value: LEGAL_NAME });
  for (const brand of ["腾讯", "华为", "字节跳动"]) {
    assert.throws(
      () => parseAnchor(brand),
      (err) =>
        err instanceof EmployerAttestationError &&
        err.code === "ANCHOR_BRAND_REJECTED" &&
        /品牌名/.test(err.message),
    );
  }
  assert.throws(
    () => parseAnchor(""),
    (err) => err instanceof EmployerAttestationError && err.code === "ANCHOR_REQUIRED",
  );
  assert.throws(
    () => parseAnchor("12345"),
    (err) => err instanceof EmployerAttestationError && err.code === "ANCHOR_INVALID_CREDIT_CODE",
  );
  assert.equal(buildJudgmentQuery(LEGAL_NAME), `${LEGAL_NAME}劳动争议`);
  assert.equal(buildJudgmentQuery(CODE), CODE);
});

test("acc-a-attest-1: 三源各自返回结果且带来源与查询时间；劳动争议按案由+年份；薪资两口径分列", async () => {
  const report = await attestEmployer(
    { subject: CODE, province: "北京市", year: 2024 },
    { adapters: successfulAdapters(), now: NOW },
  );
  assert.equal(report.schema, SCHEMA);
  assert.equal(report.ok, true);
  assert.equal(report.degraded, false);
  assert.deepEqual(report.unavailable, []);
  assert.deepEqual(report.anchor, { kind: "credit_code", value: CODE });
  assert.equal(report.queriedAt, NOW);
  for (const key of ["business", "judgments", "wages"]) {
    const source = report.sources[key];
    assert.equal(source.status, "ok");
    assert.equal(source.source, SOURCE_SPECS[key].source);
    assert.equal(source.queriedAt, NOW);
  }

  const business = report.sources.business;
  assert.equal(business.records.length, 1);
  assert.equal(business.records[0].name, LEGAL_NAME);
  assert.equal(business.records[0].creditCode, CODE);
  assert.equal(business.records[0].legalRepresentative, "马化腾");
  assert.equal(business.records[0].registrationStatus, "存续");

  const judgments = report.sources.judgments;
  assert.equal(judgments.hits, 4);
  assert.equal(judgments.zeroHit, false);
  assert.deepEqual(
    judgments.laborDisputes.map((group) => [group.cause, group.year, group.count]),
    [
      ["劳动争议", 2025, 2],
      ["劳动合同纠纷", 2024, 1],
    ],
  );
  assert.equal(judgments.laborDisputes[0].cases.length, 2);
  assert.equal(judgments.laborDisputes.flatMap((group) => group.cases).length, 3);

  const wages = report.sources.wages;
  assert.equal(wages.status, "ok");
  assert.deepEqual(Object.keys(wages.calibers), ["urban_unit", "urban_on_post"]);
  assert.equal(wages.calibers.urban_unit.value, 224608);
  assert.equal(wages.calibers.urban_unit.unit, WAGE_CALIBERS.urban_unit.unit);
  assert.equal(wages.calibers.urban_unit.status, "ok");
  assert.equal(wages.calibers.urban_on_post.value, null);
  assert.equal(wages.calibers.urban_on_post.status, "not_found");
  assert.equal(wages.calibers.urban_on_post.note, "未查到");
  for (const mergedKey of ["value", "average", "salary", "salary_min", "salary_max"]) {
    assert.equal(Object.hasOwn(wages, mergedKey), false);
  }
  assert.deepEqual(report.limitations, [...LIMITATIONS]);
  assert.match(report.zeroHitDiscipline, /零命中/);
  assert.match(report.zeroHitDiscipline, /不能反过来证明没有争议/);
  assert.equal(JSON.stringify(report).includes("无争议"), false);
});

test("acc-a-attest-1: 零命中写「检索成功、无命中」/「未查到」，不写「无争议」也不估算", async () => {
  const report = await attestEmployer(
    { subject: CODE, province: "北京市", year: 2024 },
    {
      adapters: {
        business: async () => [],
        judgments: async () => ({ count: 0, items: [] }),
        wages: async () => ({ province: "北京市", year: 2024, urban_unit: null, urban_on_post: null }),
      },
      now: NOW,
    },
  );
  assert.equal(report.sources.business.status, "empty");
  assert.equal(report.sources.business.label, "未查到");
  assert.deepEqual(report.sources.business.records, []);

  const judgments = report.sources.judgments;
  assert.equal(judgments.status, "empty");
  assert.equal(judgments.label, "检索成功、无命中");
  assert.equal(judgments.zeroHit, true);
  assert.match(judgments.note, /零命中不能反过来证明没有争议/);
  assert.deepEqual(judgments.laborDisputes, []);
  assert.equal(judgments.hits, 0);

  const wages = report.sources.wages;
  assert.equal(wages.status, "empty");
  assert.equal(wages.label, "未查到");
  for (const key of ["urban_unit", "urban_on_post"]) {
    assert.equal(wages.calibers[key].value, null);
    assert.equal(wages.calibers[key].status, "not_found");
    assert.equal(wages.calibers[key].note, "未查到");
  }
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("无争议"), false);
  assert.equal(serialized.includes("没有劳动争议"), false);
  for (const key of ["business", "judgments", "wages"]) {
    assert.equal(report.sources[key].source, SOURCE_SPECS[key].source);
    assert.equal(report.sources[key].queriedAt, NOW);
  }
});

test("裁判文书：标题可提取案由/年份；命中但无劳动争议 → 明确零劳动争议命中", async () => {
  let seen = null;
  const derived = await attestEmployer(
    { subject: LEGAL_NAME, province: "广东省", year: 2024 },
    {
      adapters: successfulAdapters({
        judgments: async (ctx) => {
          seen = ctx;
          return {
            items: [
              { title: "（2024）粤01民终99号 某某公司与某某劳动争议", court: "广州市中级人民法院" },
              { title: "（2025）粤01民终88号 某某公司与某某合同纠纷", court: "广州市中级人民法院" },
            ],
          };
        },
      }),
      now: NOW,
    },
  );
  assert.equal(seen.judgmentQuery, `${LEGAL_NAME}劳动争议`);
  assert.equal(seen.subject, LEGAL_NAME);
  assert.equal(derived.anchor.kind, "legal_name");
  assert.deepEqual(
    derived.sources.judgments.laborDisputes.map((group) => [group.cause, group.year, group.count]),
    [["劳动争议", 2024, 1]],
  );

  const nonLabor = await attestEmployer(
    { subject: CODE, province: "广东省", year: 2024 },
    {
      adapters: successfulAdapters({
        judgments: async () => ({
          items: [{ title: "（2025）粤01民终88号 某某公司与某某合同纠纷", court: "广州市中级人民法院" }],
        }),
      }),
      now: NOW,
    },
  );
  const j = nonLabor.sources.judgments;
  assert.equal(j.status, "ok");
  assert.equal(j.hits, 1);
  assert.equal(j.label, "检索成功、无劳动争议命中");
  assert.equal(j.zeroHit, true);
  assert.deepEqual(j.laborDisputes, []);
  assert.match(j.note, /零命中不能反过来证明没有争议/);
});

test("acc-a-attest-2: 某源不可用 → 该源标 unavailable + 降级路径，不以估算填充", async () => {
  const report = await attestEmployer(
    { subject: CODE, province: "北京市", year: 2024 },
    {
      adapters: successfulAdapters({
        judgments: async () => {
          throw new Error("wenshu timeout");
        },
        wages: async () => ({ unavailable: true, reason: "gateway_502" }),
      }),
      now: NOW,
    },
  );
  assert.equal(report.degraded, true);
  assert.deepEqual(report.unavailable, ["judgments", "wages"]);

  const judgments = report.sources.judgments;
  assert.equal(judgments.status, "unavailable");
  assert.match(judgments.reason, /wenshu timeout/);
  assert.ok(Array.isArray(judgments.fallback) && judgments.fallback.length > 0);
  assert.ok(judgments.fallback.some((item) => /裁判文书网/.test(item)));
  assert.equal(judgments.hits, 0);
  assert.deepEqual(judgments.laborDisputes, []);
  assert.equal(judgments.zeroHit, null);
  assert.equal(judgments.source, SOURCE_SPECS.judgments.source);
  assert.equal(judgments.queriedAt, NOW);

  const wages = report.sources.wages;
  assert.equal(wages.status, "unavailable");
  assert.equal(wages.reason, "gateway_502");
  assert.ok(Array.isArray(wages.fallback) && wages.fallback.length > 0);
  assert.ok(wages.fallback.some((item) => /人社厅/.test(item)));
  for (const key of ["urban_unit", "urban_on_post"]) {
    assert.equal(wages.calibers[key].value, null);
    assert.equal(wages.calibers[key].status, "unavailable");
  }
  assert.equal(JSON.stringify(wages.calibers).includes("estimate"), false);

  // 未受影响的源照常返回
  assert.equal(report.sources.business.status, "ok");
  assert.equal(report.sources.business.records[0].name, LEGAL_NAME);
});

test("acc-a-attest-2: 未配置适配器 / 形状不可识别 / 缺省份 → unavailable + 降级路径（不造数）", async () => {
  const noAdapters = await attestEmployer(
    { subject: CODE, province: "北京市", year: 2024 },
    { now: NOW },
  );
  assert.equal(noAdapters.degraded, true);
  assert.deepEqual(noAdapters.unavailable, ["business", "judgments", "wages"]);
  for (const key of ["business", "judgments", "wages"]) {
    assert.equal(noAdapters.sources[key].status, "unavailable");
    assert.equal(noAdapters.sources[key].reason, "adapter_not_configured");
    assert.ok(noAdapters.sources[key].fallback.length > 0);
    assert.equal(noAdapters.sources[key].source, SOURCE_SPECS[key].source);
    assert.equal(noAdapters.sources[key].queriedAt, NOW);
  }
  assert.equal(noAdapters.sources.wages.calibers.urban_unit.value, null);
  assert.equal(noAdapters.sources.wages.calibers.urban_on_post.value, null);

  const malformed = await attestEmployer(
    { subject: CODE, province: "北京市", year: 2024 },
    {
      adapters: {
        business: async () => "not-an-object",
        judgments: async () => ({ count: 5 }),
        wages: async () => ({ foo: "bar" }),
      },
      now: NOW,
    },
  );
  for (const key of ["business", "judgments", "wages"]) {
    assert.equal(malformed.sources[key].status, "unavailable");
    assert.match(malformed.sources[key].reason, /shape_unrecognized/);
    assert.ok(malformed.sources[key].fallback.length > 0);
  }
  assert.equal(malformed.sources.wages.calibers.urban_unit.value, null);

  let wagesCalled = false;
  const noProvince = await attestEmployer(
    { subject: CODE, year: 2024 },
    {
      adapters: successfulAdapters({
        wages: async () => {
          wagesCalled = true;
          return { urban_unit: 1 };
        },
      }),
      now: NOW,
    },
  );
  assert.equal(wagesCalled, false);
  assert.equal(noProvince.sources.wages.status, "unavailable");
  assert.equal(noProvince.sources.wages.reason, "province_missing");
  assert.ok(noProvince.sources.wages.fallback.some((item) => /--province/.test(item)));
  assert.equal(noProvince.sources.wages.calibers.urban_unit.value, null);
});

test("省级工资：行式口径（caliber+value）归一且只取匹配省份/年份；两口径仍分列", async () => {
  const report = await attestEmployer(
    { subject: CODE, province: "广东省", year: 2024 },
    {
      adapters: successfulAdapters({
        wages: async () => ({
          rows: [
            { province: "广东", year: 2024, caliber: "urban_unit", value: "123,456" },
            { province: "广东", year: 2024, caliber: "urban_on_post", value: 87654 },
            { province: "北京市", year: 2024, caliber: "urban_unit", value: 999999 },
          ],
        }),
      }),
      now: NOW,
    },
  );
  const wages = report.sources.wages;
  assert.equal(wages.status, "ok");
  assert.equal(wages.calibers.urban_unit.value, 123456);
  assert.equal(wages.calibers.urban_on_post.value, 87654);
  assert.equal(wages.calibers.urban_unit.status, "ok");
  assert.equal(wages.calibers.urban_on_post.status, "ok");
  assert.equal(Object.hasOwn(wages, "value"), false);
  assert.equal(Object.hasOwn(wages, "average"), false);
});

test("CLI attest：真实命令输出（--adapters / --json / --out / 文本 / 错误退出码）", (t) => {
  const dir = tmpDir(t);
  const adapterFile = path.join(dir, "adapters.mjs");
  writeFileSync(
    adapterFile,
    `
export async function business({ subject }) {
  return { records: [{ name: "深圳市腾讯计算机系统有限公司", creditCode: subject, registrationStatus: "存续" }] };
}
export async function judgments() {
  return { count: 2, items: [
    { caseNo: "（2025）粤0305民初1号", title: "劳动争议", cause: "劳动争议", year: 2025, court: "深圳市南山区人民法院" },
    { caseNo: "（2025）粤0305民初2号", title: "劳动争议", cause: "劳动争议", year: 2025, court: "深圳市南山区人民法院" }
  ] };
}
export async function wages({ province, year }) {
  return { province, year, urban_unit: 150000, urban_on_post: 120000 };
}
`,
  );
  const out = path.join(dir, "report.json");
  const result = spawnSync(
    process.execPath,
    [
      CLI,
      "attest",
      "--subject",
      CODE,
      "--province",
      "广东省",
      "--year",
      "2024",
      "--adapters",
      adapterFile,
      "--now",
      NOW,
      "--out",
      out,
      "--json",
    ],
    { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.sources.business.status, "ok");
  assert.equal(report.sources.judgments.laborDisputes[0].cause, "劳动争议");
  assert.equal(report.sources.judgments.laborDisputes[0].year, 2025);
  assert.equal(report.sources.judgments.laborDisputes[0].count, 2);
  assert.equal(report.sources.wages.calibers.urban_unit.value, 150000);
  assert.equal(report.sources.wages.calibers.urban_on_post.value, 120000);
  assert.equal(report.queriedAt, NOW);
  const saved = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(saved.sources.judgments.laborDisputes[0].count, 2);
  assert.equal(saved.out, out);

  const textRun = spawnSync(
    process.execPath,
    [CLI, "attest", "--subject", CODE, "--province", "广东省", "--year", "2024", "--adapters", adapterFile, "--now", NOW],
    { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(textRun.status, 0, textRun.stderr);
  assert.match(textRun.stdout, /来源 fd-find-data-business-mcp\/ia35_company_search/);
  assert.match(textRun.stdout, /查询时间 2026-12-27T12:00:00\.000Z/);
  assert.match(textRun.stdout, /劳动争议 · 2025 · 2 条/);
  assert.match(textRun.stdout, /urban_unit（城镇单位就业人员平均工资）: 150000 元\/年/);
  assert.match(textRun.stdout, /urban_on_post（在岗职工平均工资）: 120000 元\/年/);

  const noAdapter = spawnSync(
    process.execPath,
    [CLI, "attest", "--subject", CODE, "--province", "广东省", "--year", "2024", "--now", NOW, "--json"],
    { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(noAdapter.status, 0, noAdapter.stderr);
  const degraded = JSON.parse(noAdapter.stdout);
  assert.equal(degraded.degraded, true);
  assert.deepEqual(degraded.unavailable, ["business", "judgments", "wages"]);
  assert.equal(degraded.sources.wages.calibers.urban_unit.value, null);
  assert.ok(degraded.sources.judgments.fallback.length > 0);

  const rejected = spawnSync(
    process.execPath,
    [CLI, "attest", "--subject", "腾讯", "--province", "广东省", "--json"],
    { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(rejected.status, 2);
  assert.equal(rejected.stdout, "");
  const error = JSON.parse(rejected.stderr);
  assert.equal(error.ok, false);
  assert.equal(error.error.code, "ANCHOR_BRAND_REJECTED");
  assert.match(error.error.message, /品牌名/);
});