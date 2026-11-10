// 三面零矛盾：执行岗的"不行动条件"条数在 persona / 节奏 prompt / spec 里必须同一个数。
//
// 为什么值得一条测试：种子内部曾出现 persona 写"五条（①…⑤）、节奏 prompt 写"四条"，
// 而节奏 prompt 正是执行岗每个交易日真读到的那段文字。没有任何断言钉住这个数字，
// 于是它漂了很久（change5 3.3「三面零矛盾」本来要求的就是这件事）。
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SEED = path.join(ROOT, "paas/docs/fleet-templates/invest-trading-fleet.seed.json");
const MANIFEST = path.join(ROOT, "docs/wire-presets/pack-manifests/wire-invest-trading.json");
const SPEC = path.join(ROOT, "openspec/changes/add-investment-trading-fleet/specs/investment-trading-fleet/spec.md");

const CN = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7 };

function claimedCount(text) {
  const m = text.match(/([一二三四五六七])条不行动条件/);
  return m ? CN[m[1]] : null;
}

const seed = JSON.parse(fs.readFileSync(SEED, "utf8"));
const executor = seed.agents.find((a) => a.id === "trade-execute");
const cadence = seed.fleet.members.find((m) => m.ref === "trade-execute")
  ?? seed.fleet.members.find((m) => (m.cadence?.promptTemplate ?? "").includes("不行动条件"));

const personaN = claimedCount(executor.persona);
const promptN = claimedCount(cadence.cadence.promptTemplate);

// spec 的真源：fail-closed 要求正文里用「；」分隔的条件数
const specText = fs.readFileSync(SPEC, "utf8");
const failClosed = specText.split("### Requirement: 执行侧 fail-closed")[1].split("###")[0];
const mustLine = failClosed.split("\n").find((l) => l.includes("MUST 在下列任一条件"));
const specN = (mustLine.match(/；/g) || []).length + 1;

console.log(`  persona=${personaN}  prompt=${promptN}  spec=${specN}`);

assert.ok(personaN, "persona 里没有写「N 条不行动条件」");
assert.ok(promptN, "节奏 prompt 里没有写「N 条不行动条件」");
assert.equal(personaN, specN, `persona 说 ${personaN} 条，spec 有 ${specN} 条条件`);
assert.equal(promptN, specN, `节奏 prompt 说 ${promptN} 条，spec 有 ${specN} 条条件——执行岗每轮读到的就是这段`);

// persona 必须把每一条都点名（①…⑤），不能只写数字
for (const mark of ["①", "②", "③", "④", "⑤"].slice(0, specN)) {
  assert.ok(executor.persona.includes(mark), `persona 缺 ${mark} 条`);
}

// 卡面：description 里「核心纪律是…：A、B、C——任一成立」这一段的顿号项数。
// 这一段以前只列四条（漏了"权重实例校验失败"），而任务 1.3 的验收正是照着它写的，
// 于是"卡上四项"被当成了真源。卡面是用户最先读到的一面，必须同数。
const card = JSON.parse(fs.readFileSync(MANIFEST, "utf8")).description;
const cardSeg = card.split("核心纪律是")[1].split("——")[0];
const cardN = cardSeg.split("、").length;
assert.equal(cardN, specN, `卡面列了 ${cardN} 条条件，spec 有 ${specN} 条`);

console.log(`✓ 不行动条件四面一致：${specN} 条（spec / persona / 节奏 prompt / 卡面）`);
