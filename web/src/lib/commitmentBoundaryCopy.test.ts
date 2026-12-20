// §2.4 (onboard-commitment-market-solution): the six boundary lines are copy,
// not data — so a source scan is the local judge (no browser/build on this host).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), "utf8");
const LOCALES = ["en", "zh-CN", "ja", "fr", "es"] as const;
const KEYS = ["noJobList", "noResumeMatch", "noAts", "noLiability", "noGuaranteedHire", "trialTrio"] as const;
const bundle = (l: string) => JSON.parse(read(`../locales/${l}/common.json`));

test("six boundary lines are translated in all five locales", () => {
  for (const l of LOCALES) {
    const items = bundle(l).domainsPage.detail.boundary?.items ?? {};
    assert.deepEqual(Object.keys(items).sort(), [...KEYS].sort(), `${l}: six boundary keys`);
    for (const k of KEYS) assert.ok(items[k]?.trim(), `${l}.${k} must not be empty`);
  }
  const zh = bundle("zh-CN").domainsPage.detail.boundary.items;
  assert.match(zh.noJobList, /岗位列表/);
  assert.match(zh.noResumeMatch, /简历解析\/匹配/);
  assert.match(zh.noAts, /ATS/);
  assert.match(zh.noLiability, /不代赔.*无限责任/);
  assert.match(zh.noGuaranteedHire, /不保证录用/);
  assert.match(zh.trialTrio, /范围.*付费.*同意.*三件套/);
});

test("no positive 包就业 / 保证录用 / 平台兜底 promise in any locale", () => {
  for (const l of LOCALES) {
    const corpus = read(`../locales/${l}/common.json`);
    assert.ok(!corpus.includes("包就业"), `${l}: 包就业`);
    assert.ok(!corpus.includes("平台兜底"), `${l}: 平台兜底`);
    // 不保证录用 is required; only the un-negated promise is forbidden.
    assert.ok(!/(?<!不)保证录用/u.test(corpus), `${l}: un-negated 保证录用`);
  }
});

test("block renders only when dossier.boundary is declared", () => {
  const view = read("../components/domain/DomainSolutionView.tsx");
  assert.match(view, /dossier\?\.boundary \?/);
  assert.match(view, /domainsPage\.detail\.boundary\.items\.\$\{key\}/);
});
