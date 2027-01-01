// 真实频道探针：向 live 的 danmaku.jsonl 注入一条已知弹幕，等待 brain 经 ability 门面产出三段式回答与状态。
import fs from "node:fs";
const DMK = "D:/live-stage/danmaku.jsonl";
const STATE = "D:/live-stage/state.json";
const before = fs.readFileSync(STATE, "utf8");
const _t = Date.now();
const text = "壹座是做什么的";
fs.appendFileSync(DMK, JSON.stringify({ user: "ability-probe", text }) + "\n", "utf8");
const t0 = Date.now();
while (Date.now() - t0 < 20000) {
  await new Promise(r => setTimeout(r, 300));
  const s = JSON.parse(fs.readFileSync(STATE, "utf8"));
  if (s.updatedAt > JSON.parse(before).updatedAt && s.q && s.q.text === text) {
    console.log(JSON.stringify({ ok: !!(s.a && s.kind === "object"), obj: s.obj, kind: s.kind, recipe: s.recipe, version: s.corpus?.version, speech: s.a.slice(0, 120), ms: Date.now() - t0 }));
    process.exit(0);
  }
}
console.log(JSON.stringify({ ok: false, reason: "timeout" }));
process.exit(1);
