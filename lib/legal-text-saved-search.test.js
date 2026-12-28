// 检索式可保存复用并分享给同事（product-blueprints/serious-text.yaml us-st-saved-search）。
// 覆盖两条验收场景：
//   acc-st-saved-1 一次已调好的检索（条件含文书口径等）→ 保存并命名 → 以名重放完全相同的检索；
//   acc-st-saved-2 他人保存的检索式 → 无权限账号调用 → 明确拒绝，不返回结果也不泄露检索条件全文。
import test from "node:test";
import assert from "node:assert/strict";

import { loadDefaultCorpus, searchLegalText } from "./legal-text-caliber.js";
import {
  FORBIDDEN_LABEL,
  SavedSearchError,
  authorizeSavedSearchAccess,
  createSavedSearchStore,
  getSavedSearch,
  listSavedSearches,
  listSavedSearchRejections,
  normalizeSavedSearchConditions,
  replaySavedSearch,
  saveSavedSearch,
  shareSavedSearch,
  unshareSavedSearch,
} from "./legal-text-saved-search.js";

function storeAt(at = "2026-12-28T09:00:00.000Z") {
  return createSavedSearchStore({ now: () => at });
}

const idsOf = (result) => result.hits.map((hit) => hit.stable_id);

test("normalizeSavedSearchConditions：别名归一为同一条件指纹，口径/分页非法如实报错", () => {
  const a = normalizeSavedSearchConditions({
    query: "  合同 ",
    doc_type: "法条",
    level: "国家级",
    preset: "仅现行有效",
  });
  const b = normalizeSavedSearchConditions({
    query: "合同",
    doc_type: "statute",
    level: "national",
    preset: "effective-only",
  });
  assert.equal(a.query, "合同");
  assert.deepEqual(a.caliber, {
    doc_type: "statute",
    level: "national",
    validity: "effective",
    preset: "effective-only",
  });
  assert.equal(a.page, 1);
  assert.equal(a.page_size, 20);
  assert.equal(a.fingerprint, b.fingerprint, "别名与代码应归一为同一条件指纹");

  assert.throws(
    () => normalizeSavedSearchConditions({ query: "合同", doc_type: "不存在的类型" }),
    (err) => err instanceof SavedSearchError && err.code === "INVALID_CONDITIONS" && err.field === "doc_type",
  );
  assert.throws(
    () => normalizeSavedSearchConditions({ query: "合同", page: 0 }),
    (err) => err instanceof SavedSearchError && err.code === "INVALID_CONDITIONS" && err.field === "page",
  );
  assert.throws(
    () => normalizeSavedSearchConditions({ query: { text: "合同" } }),
    (err) => err instanceof SavedSearchError && err.code === "INVALID_CONDITIONS" && err.field === "query",
  );
});

test("acc-st-saved-1：保存并命名后以名重放，结果/口径/provenance 与保存时逐条一致", () => {
  const corpus = loadDefaultCorpus();
  const params = { query: "合同", doc_type: "法条", level: "国家级", preset: "effective-only" };
  const baseline = searchLegalText(corpus, params);
  assert.ok(baseline.hits.length >= 1, "前置：调好的检索应有命中");

  const store = storeAt();
  const saved = saveSavedSearch(store, {
    name: "合同-法条-现行有效",
    owner: "lawyer-a@firm",
    ...params,
  });
  assert.equal(saved.status, 201);
  assert.equal(saved.created, true);
  assert.equal(saved.saved_search.name, "合同-法条-现行有效");
  assert.equal(saved.saved_search.owner, "lawyer-a@firm");
  assert.equal(saved.saved_search.conditions.query, "合同");
  assert.deepEqual(saved.saved_search.conditions.caliber, {
    doc_type: "statute",
    level: "national",
    validity: "effective",
    preset: "effective-only",
  });
  assert.equal(saved.saved_search.revision, 1);

  const replayed = replaySavedSearch(store, {
    name: "合同-法条-现行有效",
    actor: "lawyer-a@firm",
    corpus,
  });
  assert.equal(replayed.query, baseline.query);
  assert.deepEqual(replayed.caliber, baseline.caliber);
  assert.equal(replayed.total, baseline.total);
  assert.deepEqual(idsOf(replayed), idsOf(baseline));
  assert.deepEqual(
    replayed.hits.map((hit) => hit.provenance),
    baseline.hits.map((hit) => hit.provenance),
  );
  assert.deepEqual(
    replayed.hits.map((hit) => hit.excerpt),
    baseline.hits.map((hit) => hit.excerpt),
  );
  assert.equal(replayed.replay.exact_conditions, true);
  assert.equal(replayed.replay.conditions_fingerprint, saved.saved_search.conditions_fingerprint);
  assert.equal(replayed.saved_search.name, "合同-法条-现行有效");
});

test("acc-st-saved-1：分页条件一并保存，按名重放保留 page_size 与逐页结果；同 owner 同名保存升修订", () => {
  const corpus = loadDefaultCorpus();
  const params = { query: "合同", preset: "effective-only", page_size: 2 };
  const baseline = searchLegalText(corpus, params);
  assert.equal(baseline.total, 3, "前置：仅现行有效的「合同」应命中 3 条");

  const store = storeAt();
  const saved = saveSavedSearch(store, { name: "合同-现行-每页2", owner: "lawyer-a@firm", ...params });
  assert.equal(saved.saved_search.page_size, 2);

  const page1 = replaySavedSearch(store, { name: "合同-现行-每页2", actor: "lawyer-a@firm", corpus });
  assert.equal(page1.page, 1);
  assert.equal(page1.page_size, 2);
  assert.equal(page1.total, 3);
  assert.equal(page1.total_pages, 2);
  assert.equal(page1.hits.length, 2);
  assert.deepEqual(idsOf(page1), idsOf(baseline));

  const page2 = replaySavedSearch(store, { name: "合同-现行-每页2", actor: "lawyer-a@firm", corpus, page: 2 });
  assert.equal(page2.page, 2);
  assert.equal(page2.hits.length, 1);
  assert.equal(page2.replay.exact_conditions, false, "翻页重放不改保存条件，指纹标记非完全等同");

  const updated = saveSavedSearch(store, { name: "合同-现行-每页2", owner: "lawyer-a@firm", query: "处罚" });
  assert.equal(updated.created, false);
  assert.equal(updated.saved_search.revision, 2);
  assert.equal(updated.saved_search.query, "处罚");
  assert.equal(updated.saved_search.created_at, "2026-12-28T09:00:00.000Z");
});

test("acc-st-saved-1：owner 共享后同事按名调用同一检索，结果与保存时同口径", () => {
  const corpus = loadDefaultCorpus();
  const baseline = searchLegalText(corpus, { query: "合同", preset: "effective-only" });
  const store = storeAt();
  saveSavedSearch(store, {
    name: "团队合同口径",
    owner: "lawyer-a@firm",
    query: "合同",
    preset: "effective-only",
  });

  assert.throws(
    () => replaySavedSearch(store, { name: "团队合同口径", actor: "lawyer-b@firm", corpus }),
    (err) => err instanceof SavedSearchError && err.code === "SAVED_SEARCH_FORBIDDEN" && err.status === 403,
    "共享前同事按名调用应被拒绝",
  );

  const shared = shareSavedSearch(store, {
    name: "团队合同口径",
    actor: "lawyer-a@firm",
    to: "lawyer-b@firm",
  });
  assert.deepEqual(shared.shared_with, ["lawyer-b@firm"]);

  const colleague = replaySavedSearch(store, { name: "团队合同口径", actor: "lawyer-b@firm", corpus });
  assert.deepEqual(idsOf(colleague), idsOf(baseline));
  assert.deepEqual(colleague.caliber, baseline.caliber);
  assert.equal(colleague.replay.exact_conditions, true);

  const list = listSavedSearches(store, { actor: "lawyer-b@firm" });
  assert.equal(list.total, 1);
  assert.equal(list.saved_searches[0].role, "shared");

  // 被共享者不能二次共享或收回
  assert.throws(
    () => shareSavedSearch(store, { name: "团队合同口径", actor: "lawyer-b@firm", to: "intern-c@firm" }),
    (err) => err instanceof SavedSearchError && err.code === "SAVED_SEARCH_FORBIDDEN",
  );

  unshareSavedSearch(store, { name: "团队合同口径", actor: "lawyer-a@firm", from: "lawyer-b@firm" });
  assert.throws(
    () => replaySavedSearch(store, { name: "团队合同口径", actor: "lawyer-b@firm", corpus }),
    (err) => err instanceof SavedSearchError && err.code === "SAVED_SEARCH_FORBIDDEN",
    "收回共享后应立即失去权限",
  );
});

test("acc-st-saved-2：无权限账号调用他人检索式被明确拒绝，不返回结果、不泄露检索条件全文", () => {
  const corpus = loadDefaultCorpus();
  const secretQuery = "商业合同违约金调整口径";
  const store = storeAt();
  saveSavedSearch(store, {
    name: "团队合同口径",
    owner: "lawyer-a@firm",
    query: secretQuery,
    doc_type: "statute",
    validity: "effective",
    page_size: 5,
  });
  const intruder = "intern-c@firm";

  let denied = null;
  try {
    replaySavedSearch(store, { name: "团队合同口径", actor: intruder, corpus });
  } catch (err) {
    denied = err;
  }
  assert.ok(denied, "无权限调用必须明确拒绝");
  assert.ok(denied instanceof SavedSearchError);
  assert.equal(denied.code, "SAVED_SEARCH_FORBIDDEN");
  assert.equal(denied.status, 403);
  assert.ok(denied.message.includes(FORBIDDEN_LABEL));
  assert.equal(denied.hits, undefined);
  assert.equal(denied.saved_search, undefined);
  assert.equal(denied.conditions, undefined);
  const serializedError = JSON.stringify({
    code: denied.code,
    message: denied.message,
    status: denied.status,
    raw: JSON.parse(JSON.stringify(denied)),
  });
  for (const needle of [secretQuery, "statute", "effective", "法条", "现行有效"]) {
    assert.ok(!serializedError.includes(needle), `拒绝响应泄露了检索条件（${needle}）：${serializedError}`);
  }

  assert.throws(
    () => getSavedSearch(store, { name: "团队合同口径", actor: intruder }),
    (err) => err instanceof SavedSearchError
      && err.code === "SAVED_SEARCH_FORBIDDEN"
      && !JSON.stringify(err).includes(secretQuery)
      && !String(err.message).includes(secretQuery),
  );

  const access = authorizeSavedSearchAccess(store, { name: "团队合同口径", actor: intruder });
  assert.equal(access.allowed, false);
  assert.equal(access.status, 403);
  assert.equal("saved_search" in access, false);
  assert.ok(!JSON.stringify(access).includes(secretQuery));

  const list = listSavedSearches(store, { actor: intruder });
  assert.equal(list.total, 0);
  assert.ok(!JSON.stringify(list).includes(secretQuery));

  const rejections = listSavedSearchRejections(store, { actor: intruder });
  assert.ok(rejections.total >= 2, "拒绝事件应可查（replay/get/authorize 各一条）");
  for (const event of rejections.events) {
    assert.ok(!JSON.stringify(event).includes(secretQuery));
    assert.equal("query" in event, false);
    assert.equal("caliber" in event, false);
  }
});

test("saveSavedSearch：名称/账号校验、跨 owner 同名拒绝、不存在按 404 拒绝", () => {
  const store = storeAt();
  assert.throws(
    () => saveSavedSearch(store, { name: "  ", owner: "lawyer-a@firm", query: "合同" }),
    (err) => err instanceof SavedSearchError && err.code === "INVALID_NAME" && err.status === 400,
  );
  assert.throws(
    () => saveSavedSearch(store, { name: "合同口径", query: "合同" }),
    (err) => err instanceof SavedSearchError && err.code === "MISSING_ACTOR" && err.status === 400,
  );

  saveSavedSearch(store, { name: "合同口径", owner: "lawyer-a@firm", query: "合同" });
  assert.throws(
    () => saveSavedSearch(store, { name: "合同口径", owner: "lawyer-b@firm", query: "处罚" }),
    (err) => err instanceof SavedSearchError && err.code === "SAVED_SEARCH_NAME_TAKEN" && err.status === 409,
  );
  // 他人尝试覆盖未遂，原检索式保持不变
  const original = getSavedSearch(store, { name: "合同口径", actor: "lawyer-a@firm" });
  assert.equal(original.saved_search.query, "合同");

  assert.throws(
    () => replaySavedSearch(store, { name: "不存在的检索式", actor: "lawyer-a@firm", corpus: loadDefaultCorpus() }),
    (err) => err instanceof SavedSearchError && err.code === "SAVED_SEARCH_NOT_FOUND" && err.status === 404,
  );
});
test("acc-st-saved-1：历史版本开关（include_historical）随条件一并保存并原样重放", () => {
  const corpus = loadDefaultCorpus();
  const baseline = searchLegalText(corpus, {
    query: "合同",
    preset: "effective-only",
    include_historical: true,
  });
  assert.ok(baseline.hits.length >= 1, "前置：带历史版本的调好检索应有命中");

  const store = storeAt();
  const saved = saveSavedSearch(store, {
    name: "合同-现行含历史",
    owner: "lawyer-a@firm",
    query: "合同",
    preset: "effective-only",
    include_historical: "true",
  });
  assert.equal(saved.saved_search.include_historical, true);
  assert.equal(saved.saved_search.conditions.include_historical, true);

  const replayed = replaySavedSearch(store, {
    name: "合同-现行含历史",
    actor: "lawyer-a@firm",
    corpus,
  });
  assert.equal(replayed.include_historical, true);
  assert.equal(replayed.total, baseline.total);
  assert.deepEqual(idsOf(replayed), idsOf(baseline));
  assert.equal(replayed.replay.exact_conditions, true);

  assert.throws(
    () => normalizeSavedSearchConditions({ query: "合同", include_historical: "maybe" }),
    (err) => err instanceof SavedSearchError
      && err.code === "INVALID_CONDITIONS"
      && err.field === "include_historical",
  );
});
