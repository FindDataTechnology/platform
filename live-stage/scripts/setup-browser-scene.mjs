// 创建 OBS 场景 browser（浏览器实时画面）与 qr（入场二维码）
import crypto from "node:crypto";
const PASSWORD = process.env.OBS_PASSWORD || "finddata-live-2026";
const ws = new WebSocket("ws://127.0.0.1:4455");
let seq = 0; const pending = new Map();
const sha = (s) => crypto.createHash("sha256").update(s).digest("base64");
const call = (method, params = {}, ms = 25000) => new Promise((res, rej) => {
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
ws.addEventListener("error", (e) => console.log("ws error " + (e.message || e.type)));

async function ensureScene(name, inputName, url) {
  const scenes = (await call("GetSceneList")).scenes.map((s) => s.sceneName);
  if (!scenes.includes(name)) {
    await call("CreateScene", { sceneName: name });
    console.log("created scene: " + name);
  } else console.log("scene exists: " + name);
  const inputs = (await call("GetInputList")).inputs || [];
  if (!inputs.some((i) => i.inputName === inputName)) {
    await call("CreateInput", {
      sceneName: name,
      inputName,
      inputKind: "browser_source",
      inputSettings: { url, width: 1080, height: 1920, fps: 15, shutdown: false },
      sceneItemEnabled: true,
    });
    console.log("created input: " + inputName);
  } else console.log("input exists: " + inputName);
  const it = await call("GetSceneItemId", { sceneName: name, sourceName: inputName });
  await call("SetSceneItemTransform", {
    sceneName: name,
    sceneItemId: it.sceneItemId,
    sceneItemTransform: { positionX: 0, positionY: 0, boundsWidth: 1080, boundsHeight: 1920, boundsType: "OBS_BOUNDS_STRETCH", boundsAlignment: 0 },
  });
  console.log(inputName + " fitted to 1080x1920 in " + name);
}

async function run() {
  await ensureScene("browser", "CastBrowser", "http://127.0.0.1:8787/cast.html");
  await ensureScene("qr", "HallQR", "http://127.0.0.1:8790/");
  const after = (await call("GetSceneList")).scenes.map((s) => s.sceneName);
  console.log("scenes: " + after.join(","));
}
