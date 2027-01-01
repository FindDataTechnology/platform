// 验收 S-live-video-library（live-stage/server/brain.mjs + server.mjs + pages/video.html + 真语料/片库）
// A1 片库中有片源且语料条目引用 → 先播开场白，再切全屏播放器放片，播完自动回字幕舞台
// A2 播放中的帧：无 LIVE 顶栏与讲稿蒙版常驻（开场 3 秒除外），字幕仅在说话时出现
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const INTRO = path.join(STAGE, "server", "intro.mjs");
const SERVER = path.join(STAGE, "server", "server.mjs");
const BRAIN = path.join(STAGE, "server", "brain.mjs");
const DIRECTOR = path.join(STAGE, "scripts", "director.mjs");
const VIDEO_HTML = path.join(STAGE, "pages", "video.html");
const ffmpegOk = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" }).status === 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error("timeout waiting for " + label);
}

function freePort() {
  return new Promise((resolve, reject) => {
    import("node:net").then(({ default: net }) => {
      const s = net.createServer();
      s.once("error", reject);
      s.listen(0, "127.0.0.1", () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
    });
  });
}

test("A1 片库片源 + 语料引用：先播开场白，再切播放器放片，ended 自动回字幕舞台", async (t) => {
  assert.ok(ffmpegOk, "需要 ffmpeg 生成真视频夹具");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-video-"));
  const bin = path.join(root, "bin");
  const outDir = path.join(root, "out");
  const videosDir = path.join(root, "videos");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(videosDir, { recursive: true });

  // 1) 真语料：条目引用片库 demo.kind=video → introAnswer 返回开场白三段 + intent video:<id>
  const { answer } = await import(pathToFileURL(INTRO).href);
  const hit = answer("有宣传片吗", "弹幕A", "live");
  assert.equal(hit.id, "promo-video");
  assert.equal(hit.intent, "video:tide-v5");
  assert.ok(hit.speech.startsWith("光说没用，我直接放片。"));
  assert.ok(hit.speech.includes("我们有一支潮汐 Tide 的宣传片"));
  assert.ok(hit.speech.endsWith("看完哪一块想细讲，打弹幕说一声。"));
  const recipes = JSON.parse(fs.readFileSync(path.join(STAGE, "content", "recipes.json"), "utf8"));
  assert.deepEqual(recipes.recipes.video.demo, { kind: "video", id: "tide-v5", hold: 120000 });
  const items = JSON.parse(fs.readFileSync(path.join(STAGE, "content", "corpora", "live.v1.json"), "utf8")).items;
  const videoRefs = items.filter((i) => i.demo && i.demo.kind === "video").map((i) => i.demo.id);
  assert.ok(videoRefs.includes("tide-v5"), "语料中应有条目引用片库 tide-v5");

  // 2) 真视频夹具 + 临时运行态片库
  const mp4 = path.join(videosDir, "tide-v5.mp4");
  const gen = spawnSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "color=c=0x1e66f5:s=320x180:d=1",
    "-pix_fmt", "yuv420p", "-c:v", "libx264", "-movflags", "+faststart", mp4,
  ], { encoding: "utf8" });
  assert.equal(gen.status, 0, gen.stderr);
  fs.writeFileSync(path.join(videosDir, "videos.json"), JSON.stringify({
    items: { "tide-v5": { file: "tide-v5.mp4", title: "潮汐 Tide 宣传片", fit: "cover", seconds: 1 } },
  }));

  // 3) 真 server.mjs 提供片库与播放上报落盘
  const port = await freePort();
  const srv = spawn(process.execPath, [SERVER], {
    env: { ...process.env, STAGE_PORT: String(port), LIVE_STAGE_ROOT: root },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => srv.kill("SIGKILL"));
  await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${port}/state`)).ok; } catch (e) { return false; }
  }, 5000, "server up");
  const metaRes = await fetch(`http://127.0.0.1:${port}/videos.json`);
  assert.equal(metaRes.status, 200);
  const meta = await metaRes.json();
  assert.equal(meta.items["tide-v5"].file, "tide-v5.mp4");
  const vidRes = await fetch(`http://127.0.0.1:${port}/videos/tide-v5.mp4`);
  assert.equal(vidRes.status, 200);
  assert.equal(vidRes.headers.get("content-type"), "video/mp4");
  const bytes = Buffer.from(await vidRes.arrayBuffer());
  assert.equal(bytes.length, fs.statSync(mp4).size);
  assert.equal(bytes.subarray(4, 8).toString("ascii"), "ftyp");
  const pageRes = await fetch(`http://127.0.0.1:${port}/video.html?id=tide-v5`);
  assert.equal(pageRes.status, 200);
  assert.match(await pageRes.text(), /寻数星研 · 片场放映/);
  const post = await fetch(`http://127.0.0.1:${port}/api/player`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "tide-v5", ended: true, t: 1, d: 1 }),
  });
  assert.equal(post.status, 204);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, "video-state.json"), "utf8")), { id: "tide-v5", ended: true, t: 1, d: 1 });
  fs.rmSync(path.join(outDir, "video-state.json"));

  // 4) 真 brain.mjs 子进程：假 node 只拦 director.mjs 调用（OBS 在 Windows 舞台机），TTS 缓存预置避免联网
  const logFile = path.join(root, "director.log");
  const fakeNode = path.join(bin, "node");
  fs.writeFileSync(fakeNode, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$DIRECTOR_LOG\"\nexit 0\n");
  fs.chmodSync(fakeNode, 0o755);
  const cacheDir = path.join(root, "cache", "tts");
  fs.mkdirSync(cacheDir, { recursive: true });
  const key = crypto.createHash("md5").update("zh-CN-XiaoxiaoNeural|" + hit.speech).digest("hex") + ".mp3";
  const size = Math.round((hit.speech.length / 5) * 6000);
  fs.writeFileSync(path.join(cacheDir, key), Buffer.alloc(size, 1));
  fs.writeFileSync(path.join(root, "danmaku.jsonl"), "");

  const brain = spawn(process.execPath, [BRAIN], {
    env: { ...process.env, LIVE_STAGE_ROOT: root, PATH: `${bin}:${process.env.PATH}`, DIRECTOR_LOG: logFile },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let brainOut = "";
  brain.stdout.on("data", (c) => { brainOut += c.toString(); });
  brain.stderr.on("data", (c) => { brainOut += c.toString(); });
  t.after(() => brain.kill("SIGKILL"));
  await waitFor(() => fs.existsSync(path.join(root, "state.json")), 4000, "brain state boot");

  const readCalls = () => {
    if (!fs.existsSync(logFile)) return [];
    return fs.readFileSync(logFile, "utf8").split(/\r?\n/).filter(Boolean).map((line) => {
      const idx = line.indexOf("director.mjs ");
      return idx >= 0 ? line.slice(idx + "director.mjs ".length).trim() : line;
    });
  };

  // 弹幕进来 → 命中 promo-video → 念白（TTS 缓存命中）→ 才切 video:tide-v5
  fs.appendFileSync(path.join(root, "danmaku.jsonl"), JSON.stringify({ user: "观众", text: "有宣传片吗" }) + "\n");
  await waitFor(() => readCalls().some((c) => c.startsWith("video tide-v5")), 5000, "director video tide-v5");
  const calls = readCalls();
  assert.equal(calls[0], "video tide-v5", `首个舞台动作必须是放片（放片前不切空场景）：${calls.join(" | ")}`);
  assert.match(brainOut, /\[tts\] turn=1 CACHE HIT/);
  assert.match(brainOut, /\[stage\] video start tide-v5 hold=16000ms/);
  const st = JSON.parse(fs.readFileSync(path.join(root, "state.json"), "utf8"));
  assert.equal(st.q.text, "有宣传片吗");
  assert.equal(st.a, hit.speech);
  assert.equal(st.speaking, false);
  await sleep(1600);

  // 播放页上报 ended=true → brain watchEnded 收片，2.5s 后回字幕舞台（director stage 清片源切 demo）
  fs.writeFileSync(path.join(outDir, "video-state.json"), JSON.stringify({ id: "tide-v5", t: 1, d: 1, ended: true }));
  await waitFor(() => readCalls().some((c) => c === "stage"), 7000, "director stage revert");
  const after = readCalls();
  assert.deepEqual(after, ["video tide-v5", "stage"]);
  assert.match(brainOut, /\[stage\] video ended tide-v5 -> revert in 2500ms/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("A2 video.html 播放帧规则：满幅片整幅装进居中安全区、字幕只在 speaking 时出现、片尾复原、片源失败兜底", () => {
  const html = fs.readFileSync(VIDEO_HTML, "utf8");
  // 满幅默认模式，初始无字幕
  assert.match(html, /<body data-fit="cover">/);
  assert.match(html, /<div class="cap hide" id="capbox">/);
  assert.match(html, /\.cap\.hide \{ opacity: 0; pointer-events: none; \}/);
  // 满幅模式：片子装进安全区居中（左右 160px 的居中安全区），不再 1080 满铺被手机两端裁字
  assert.match(html, /\.stagebox \{\s*position: absolute; left: var\(--safe-left, 44px\); right: var\(--safe-right, 44px\);/);
  assert.match(html, /top: var\(--safe-top, 170px\); bottom: var\(--safe-bottom, 660px\);\s*display: flex; align-items: center; justify-content: center;/);
  assert.match(html, /#v \{\s*width: auto; height: auto; max-width: 100%; max-height: 100%; object-fit: contain;/);
  // 讲解字幕出现时把片子收上去，不压片子自己的烧录字幕
  assert.match(html, /body\[data-fit="cover"\]\.has-cap \.stagebox \{ bottom: calc\(var\(--safe-bottom, 660px\) \+ 168px\); \}/);
  // 满幅片自带标题栏：不再压一条 LIVE 顶栏；卡片模式保留顶栏
  assert.match(html, /body\[data-fit="cover"\] \.top \{ display: none; \}/);
  assert.match(html, /body\[data-fit="card"\] \.top \{ margin-bottom: 16px; flex: none; \}/);
  assert.match(html, /body\[data-fit="card"\] #v \{ width: 100%; height: 100%; object-fit: contain; background: transparent; border-radius: 0; box-shadow: none; \}/);
  // 字幕由 /state 的 speaking 驱动：说话才显示，说完 hide + 移除 has-cap
  assert.match(html, /setCap\(j && j\.a, !!\(j && j\.speaking\)\);/);
  assert.match(html, /function setCap\(text, on\)[\s\S]*?capBox\.classList\.remove\("hide"\); document\.body\.classList\.add\("has-cap"\);/);
  assert.match(html, /capBox\.classList\.add\("hide"\); document\.body\.classList\.remove\("has-cap"\);/);
  // 插话避让：speaking 时把片子音量压到 12%，说完恢复（不暂停片子，回场计时不受影响）
  assert.match(html, /setDuck\(!!\(j && j\.speaking\)\);/);
  assert.match(html, /function setDuck\(on\)[\s\S]*?v\.volume = on \? 0\.12 : 1;/);
  // 片尾收字幕并进入 ended 态
  assert.match(html, /function showEnd\(\)[\s\S]*?setCap\("", false\);[\s\S]*?document\.body\.classList\.add\("ended-mode"\);/);
  // 播放结束上报
  assert.match(html, /v\.addEventListener\("ended", \(\) => report\(true\)\);/);
  // 片源缺失 / 解码失败 / 起播失败：报 ended 让 brain 尽快收回舞台，不把空片场留在直播里
  assert.match(html, /v\.addEventListener\("error", \(\) => fail\(/);
  assert.match(html, /fail\("未在片库登记"\);/);
  assert.match(html, /function report\(ended\) \{\s*if \(failed\) return;/);
  assert.match(html, /ended: true, error:/);
});
