// 一次性搭建「片库放映」场景：场景 video + 浏览器源 VideoPlayer（1080x1920）
// 顺带把 VideoPlayer 的音频监听从 OBS 默认改成「监听并输出」：
// 直播伴侣抓的是系统桌面声音（小研的 TTS 就是走这条路到观众耳朵的），
// 所以片子自带的声音也必须回到系统输出设备才听得到。
import crypto from "node:crypto";

const PASSWORD = process.env.OBS_PASSWORD || "finddata-live-2026";
const SCENE = "video";
const INPUT = "VideoPlayer";
const ws = new WebSocket("ws://127.0.0.1:4455");
let seq = 0;
const pending = new Map();
const sha = (s) => crypto.createHash("sha256").update(s).digest("base64");
const call = (method, params = {}, ms = 20000) =>
  new Promise((res, rej) => {
    const id = `r${++seq}`;
    const t = setTimeout(() => { pending.delete(id); rej(new Error("timeout " + method)); }, ms);
    pending.set(id, { res, rej, t });
    ws.send(JSON.stringify({ op: 6, d: { requestType: method, requestId: id, requestData: params } }));
  });

ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.op === 0) {
    const { rpcVersion, authentication } = m.d;
    const ident = { rpcVersion };
    if (authentication) ident.authentication = sha(sha(PASSWORD + authentication.salt) + authentication.challenge);
    ws.send(JSON.stringify({ op: 1, d: ident }));
  } else if (m.op === 2) {
    run().then(() => ws.close()).catch((e) => { console.log("ERR " + e.message); ws.close(); });
  } else if (m.op === 7) {
    const { requestId, requestStatus, responseData } = m.d;
    const p = pending.get(requestId); if (!p) return;
    pending.delete(requestId); clearTimeout(p.t);
    if (requestStatus.result) p.res(responseData || {});
    else p.rej(new Error(requestStatus.code + " " + requestStatus.comment));
  }
});
ws.addEventListener("error", (e) => { console.log("ws error " + (e.message || e.type)); process.exit(3); });

async function run() {
  const scenes = (await call("GetSceneList")).scenes.map((s) => s.sceneName);
  if (!scenes.includes(SCENE)) {
    await call("CreateScene", { sceneName: SCENE });
    console.log("created scene " + SCENE);
  }
  const inputs = (await call("GetInputList")).inputs.map((i) => i.inputName);
  if (!inputs.includes(INPUT)) {
    await call("CreateInput", {
      sceneName: SCENE,
      inputName: INPUT,
      inputKind: "browser_source",
      inputSettings: { url: "about:blank", width: 1080, height: 1920, fps: 30, shutdown: false, reroute_audio: false },
      sceneItemEnabled: true,
    });
    console.log("created input " + INPUT);
  }
  try {
    await call("SetInputAudioMonitorType", { inputName: INPUT, monitorType: "OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT" });
    const m = await call("GetInputAudioMonitorType", { inputName: INPUT });
    console.log("monitor=" + (m.monitorType || JSON.stringify(m)));
  } catch (e) { console.log("monitor fail " + e.message); }
  const items = await call("GetSceneItemList", { sceneName: SCENE });
  for (const it of items.sceneItems) console.log("  [" + SCENE + "] " + it.sourceName + " enabled=" + it.sceneItemEnabled);
  console.log("done");
}
