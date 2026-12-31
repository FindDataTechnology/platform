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

async function run() {
  const scenes = (await call("GetSceneList")).scenes.map((s) => s.sceneName);
  console.log("scenes before: " + scenes.join(","));
  if (!scenes.includes("web")) {
    await call("CreateScene", { sceneName: "web" });
    console.log("created scene: web");
  }
  const inputs = (await call("GetInputList")).inputs || [];
  if (!inputs.some((i) => i.inputName === "WebBrowser")) {
    await call("CreateInput", {
      sceneName: "web",
      inputName: "WebBrowser",
      inputKind: "browser_source",
      inputSettings: { url: "https://www.finddatatech.cloud", width: 1080, height: 1920, fps: 30 },
      sceneItemEnabled: true,
    });
    console.log("created input: WebBrowser");
  } else {
    console.log("WebBrowser exists");
  }
  const it = await call("GetSceneItemId", { sceneName: "web", sourceName: "WebBrowser" });
  await call("SetSceneItemTransform", {
    sceneName: "web",
    sceneItemId: it.sceneItemId,
    sceneItemTransform: { positionX: 0, positionY: 0, boundsWidth: 1080, boundsHeight: 1920, boundsType: "OBS_BOUNDS_STRETCH", boundsAlignment: 0 },
  });
  console.log("WebBrowser fitted to 1080x1920");
  const after = (await call("GetSceneList")).scenes.map((s) => s.sceneName);
  console.log("scenes after: " + after.join(","));
}
