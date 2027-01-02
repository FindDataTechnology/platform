import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { scanInitOrder } from "../scripts/check-facet-init-order.mjs";

// 2027-01-02 真事故的最小复刻：register 调用里引用了后面才声明（且未初始化）的 let。
const BROKEN = `
const app = {};
let wake = null;
registerAbilityCloudAccessRoutes(app, {
  store,
  listHosted: abilityStore ? abilityStore.listAbilities() : null,
});
let abilityStore = null;
abilityStore = createAbilityStore({ db });
`;

const FIXED = `
const app = {};
let abilityStore = null;
abilityStore = createAbilityStore({ db });
registerAbilityCloudAccessRoutes(app, {
  store,
  listHosted: abilityStore ? abilityStore.listAbilities() : null,
});
`;

test("后置声明的 let 被 register* 调用引用 → 报启动期 TDZ 风险", () => {
  const { ok, violations } = scanInitOrder(BROKEN);
  assert.equal(ok, false);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].name, "abilityStore");
  assert.ok(violations[0].declaredAt > violations[0].usedAt, "声明必须在引用之后才算违规");
  assert.match(violations[0].context, /registerAbilityCloudAccessRoutes/);
});

test("先声明后注册 → 通过", () => {
  const { ok, violations } = scanInitOrder(FIXED);
  assert.equal(ok, true);
  assert.deepEqual(violations, []);
});

test("声明在调用之后但调用没引用它 → 不误报", () => {
  const source = `
registerFoo(app, { store });
let laterThing = null;
`;
  assert.equal(scanInitOrder(source).ok, true);
});

test("真实的 facet/index.js 必须无启动期 TDZ 风险", () => {
  const source = readFileSync(new URL("../facet/index.js", import.meta.url), "utf8");
  const { ok, violations } = scanInitOrder(source);
  assert.equal(ok, true, `facet/index.js 有 TDZ 风险: ${JSON.stringify(violations)}`);
});
