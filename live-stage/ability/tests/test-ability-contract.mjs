// live-stage ability 契约自检：真读能力门面 + 频道矩阵 + 档案，验跨频道复用关系。
// 用法：node ability/test-ability-contract.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// 门面按 LIVE_STAGE_ROOT/intro.mjs、tts.mjs 加载唯一实现。两份实现文件的位置随部署布局变：
// 仓里 ability/ 与 intro.mjs 同级（本文件在 ability/tests/ 下，HERE 就是能力根）；
// Windows 部署把能力元数据放 D:\live-stage\ability\，实现留在 D:\live-stage\。
// 所以向上探测，而不是写死一级。
const STAGE = path.resolve(HERE, "..");
// 分层仓在 STAGE/server/，旧平铺部署在 STAGE/ 根：两处都认。
const IMPL_DIRS = [path.join(STAGE, "server"), STAGE];
const IMPL_ROOT = IMPL_DIRS.find((d) =>
  fs.existsSync(path.join(d, "intro.mjs")) && fs.existsSync(path.join(d, "tts.mjs")),
);
assert.ok(IMPL_ROOT, `找不到 intro.mjs / tts.mjs（找过 ${IMPL_DIRS.join(", ")}）`);
process.env.LIVE_STAGE_ROOT = process.env.LIVE_STAGE_ROOT || STAGE.replace(/\\/g, "/");
process.env.LIVE_CONTENT = process.env.LIVE_CONTENT || path.join(STAGE, "content").replace(/\\/g, "/");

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

// 2) 频道矩阵：每个频道声明的 consumes 必须都已注册；有音频入口的频道必须消费「听」的能力
assert.equal(channels.abilities.length, 4);
for (const id of channels.abilities) assert.ok(manifest.abilities.some((a) => a.id === id), `unknown ability ${id}`);
for (const [cid, c] of Object.entries(channels.channels)) {
  for (const id of c.consumes) assert.ok(channels.abilities.includes(id), `${cid} consumes unknown ${id}`);
  for (const k of ["input", "execute", "present", "play"]) assert.ok(c.adapters[k]?.module, `${cid}.adapters.${k} missing`);
}
// live 与 meeting 仍共用三项呈现能力（这是本次重构前就成立的复用关系，不能被新能力冲掉）
for (const cid of ["live", "meeting"]) {
  for (const id of ["stage-present", "intro-corpus", "voice-tts"]) {
    assert.ok(channels.channels[cid].consumes.includes(id), `${cid} 必须消费 ${id}`);
  }
}
// LiveKit 频道：与浏览器通道共用同一分段能力，只是取帧方式不同
const lk = channels.channels.livekit;
assert.ok(lk, "livekit channel missing");
assert.deepEqual(lk.consumes, channels.abilities, "livekit must consume all common abilities");
assert.equal(lk.adapters.hear.module.includes("meeting-presence"), true, "livekit adapters.hear must point at meeting-presence");
assert.equal(lk.hear, "livekit-track");
// 浏览器通道（Jitsi 网页）也真的听：消费 meeting-presence，走 WebRTC 截轨
assert.equal(channels.channels.meeting.consumes.includes("meeting-presence"), true, "meeting 必须消费 meeting-presence");
assert.equal(channels.channels.meeting.hear, "browser-webrtc");
// 直播与会场是纯文字/弹幕输入：不消费听的能力，也不该假装有
assert.equal(channels.channels.live.consumes.includes("meeting-presence"), false, "live 没有音频入口");
assert.equal(channels.channels.live.hear, "none");
assert.deepEqual(channels.channels.hall.consumes, ["stage-present", "intro-corpus"]);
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

// 4) 真加载两个通用门面，验关键导出与一次真实问答（三段式 + 版本来源）
const intro = await import(pathToFileURL(path.join(HERE, "intro-corpus/index.mjs")).href);
const voice = await import(pathToFileURL(path.join(HERE, "voice-tts/index.mjs")).href);
assert.equal(typeof intro.answer, "function");
assert.equal(typeof intro.activeCorpus, "function");
assert.equal(typeof voice.synth, "function");
assert.equal(typeof voice.cacheKey, "function");
assert.equal(typeof voice.plausible, "function");
const info = intro.activeCorpus("live");
assert.ok(info.version && info.items > 0, "activeCorpus live invalid");
const r = intro.answer("壹座是做什么的", "probe", "live");
assert.ok(r && r.speech && r.intent && r.version, "answer should return three-part speech + intent + version");
const key = voice.cacheKey("测试文本", "zh-CN-XiaoxiaoNeural");
assert.ok(/^[a-f0-9]{32}\.mp3$/.test(key), "cacheKey format");
const prose = "这是一段用来校验语音完整性的测试文本，长度足以落在合理字数与音频秒数区间之内。";
assert.equal(voice.plausible(prose, 6000 * 10), true);

console.log(`PASS live-stage abilities: ${manifest.abilities.length} abilities, ${Object.keys(channels.channels).length} channels, corpus=${info.version}/${info.items} items`);
