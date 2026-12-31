// live-stage ability 契约自检：真读能力门面 + 频道矩阵 + 档案，验跨频道复用关系。
// 用法：node ability/test-ability-contract.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../abilities/live-stage");


const read = (p) => JSON.parse(fs.readFileSync(path.join(HERE, p), "utf8"));
const manifest = read("manifest.json");
const channels = read("channels.json");
const profiles = read("stage-present/profiles.json");

// 1) 每个声明的 ability 都有契约文件与可加载门面
for (const a of manifest.abilities) {
  const dir = path.join(HERE, a.id);
  const doc = JSON.parse(fs.readFileSync(path.join(HERE, a.path.replace(/^ability\//, "")), "utf8"));
  assert.equal(doc.id, a.id, `${a.id} id mismatch`);
  assert.equal(doc.schema, "ability/1", `${a.id} schema`);
  assert.ok(fs.existsSync(path.join(HERE, a.spec.replace(/^ability\//, ""))), `${a.id} spec missing`);
  assert.ok(doc.contract && doc.contract.input && doc.contract.output && doc.contract.boundary, `${a.id} contract incomplete`);
  assert.ok(Array.isArray(doc.consumers) && doc.consumers.length >= 2, `${a.id} must be shared by >=2 consumers`);
  if (a.id !== "stage-present") {
    assert.ok(fs.existsSync(path.join(dir, "index.mjs")), `${a.id} facade missing`);
  }
}

// 2) 频道矩阵：live 与 meeting 必须共用三能力，且 adapter 四要素齐全
assert.equal(channels.abilities.length, 3);
for (const id of channels.abilities) assert.ok(manifest.abilities.some((a) => a.id === id), `unknown ability ${id}`);
for (const cid of ["live", "meeting"]) {
  const c = channels.channels[cid];
  assert.ok(c, `channel ${cid} missing`);
  assert.deepEqual(c.consumes, channels.abilities, `${cid} must consume all common abilities`);
  for (const k of ["input", "execute", "present", "play"]) assert.ok(c.adapters[k]?.module, `${cid}.adapters.${k} missing`);
}
assert.ok(channels.channels.meeting.canvas.w === 1920 && channels.channels.meeting.canvas.h === 1080);
assert.ok(channels.channels.live.canvas.w === 1080 && channels.channels.live.canvas.h === 1920);

// 3) stage-present 档案覆盖 live / meeting，预设参数齐全
for (const cid of ["live", "meeting"]) {
  const ch = profiles.channels[cid];
  assert.ok(ch, `profiles channels.${cid} missing`);
  assert.equal(ch.canvas.w, channels.channels[cid].canvas.w);
  assert.equal(ch.canvas.h, channels.channels[cid].canvas.h);
  assert.ok(ch.current && ch.profiles[ch.current], `${cid} current preset invalid`);
  for (const [name, p] of Object.entries(ch.profiles)) {
    for (const k of ["top", "bottom", "left", "right"]) assert.equal(typeof p[k], "number", `${cid}/${name}.${k}`);
  }
}

// 4) 门面源码契约：必须经统一入口消费 intro.mjs / tts.mjs，不得各自直连实现
for (const [id, impl] of [["intro-corpus", "intro.mjs"], ["voice-tts", "tts.mjs"]]) {
  const src = fs.readFileSync(path.join(HERE, id, "index.mjs"), "utf8");
  assert.ok(src.includes(impl) && src.includes("LIVE_STAGE_ROOT"), `${id} facade must resolve ${impl} via LIVE_STAGE_ROOT`);
}
// 5) 真机证据对账：CI 侧核对同日 Windows 实测读数，不把快照冒充 CI 抓拍
const ev = JSON.parse(fs.readFileSync(path.join(HERE, "evidence-windows-probe.json"), "utf8"));
assert.equal(ev.evidenceMode, "mixed");
assert.ok(ev.note && ev.note.includes("非 CI"));
assert.equal(ev.contractSelfTest.startsWith("PASS live-stage abilities: 3 abilities, 3 channels"), true);
assert.equal(ev.liveProbe.ok, true);
assert.equal(ev.liveProbe.obj, "yizuo");
assert.equal(ev.liveProbe.version, "1.2.0");
assert.equal(ev.httpState["GET /layout.json"].includes("channel=live"), true);
assert.equal(ev.blueprintStoryProbe.startsWith("pass us-zhiyu-voice-meeting.acc-zhiyu-voice-1"), true);

console.log(`PASS live-stage abilities: ${manifest.abilities.length} abilities, ${Object.keys(channels.channels).length} channels, evidenceMode=${ev.evidenceMode}`);
