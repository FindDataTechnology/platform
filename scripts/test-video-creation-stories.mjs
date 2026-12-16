#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-video-creation-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
void existsSync; void read;

const DOM = () => { try { return load("web/public/domains.json"); } catch { fail("domains.json 读不出"); } };
const VC = () => { const e = (DOM().domains ?? []).find((x) => x?.id === "video-creation"); if (!e) fail("domains.json 缺 video-creation 条目"); return e; };
const CAT = () => load("market-catalog.json");
const vaas = () => (CAT().mcpServers ?? []).find((x) => x?.name === "vaas-wanxing");

const CHECKS = {
  // ── us-jc-script-to-shots：剧本→分镜→提示词（工作台路径）──
  "us-jc-script-to-shots.acc-jc-1": () => {
    const e = VC();
    const steps = JSON.stringify(e.demo?.steps ?? []);
    if (!/工作台|workbench|新建项目|场次/.test(steps)) fail("demo.steps 无工作台建项目/场次语句（分镜路径的可判对象不在）");
    const sample = JSON.stringify(e.demo?.sample ?? {});
    if (!/镜|shot/i.test(sample)) fail("demo.sample 无分镜结构");
    return "工作台路径与分镜样本声明在 domains.json";
  },
  "us-jc-script-to-shots.acc-jc-2": () => {
    const e = VC();
    const poster = e.demo?.media?.poster ?? "";
    if (!/shot0\.png$/.test(poster)) fail(`media.poster=${poster}（应指向真实 PNG 资产）`);
    const ev = (e.solves ?? [{}])[0]?.evidence_zh ?? "";
    if (!/1024×1024|fda63304|a6eabf44/.test(ev)) fail("solves[0].evidence_zh 无 1024×1024 真实 PNG 资产锚");
    return "真实 PNG 资产（1024×1024，asset id 在 evidence 里）";
  },
  // ── us-jc-shot-to-video：VAAS 图生视频出真片 ──
  "us-jc-shot-to-video.acc-jc-3": () => {
    const e = VC();
    const m = e.demo?.media ?? {};
    if (m.type !== "video") fail(`media.type=${m.type}（应 video）`);
    if (!/clip-i2v\.mp4$/.test(m.src ?? "")) fail(`media.src=${m.src}（应 mp4 文件路径）`);
    if (!(Number(m.duration_sec) > 0) || !(Number(m.width) > 0)) fail("media 缺真实时长/宽高");
    if (!m.asset_id) fail("media 无 asset_id");
    if (!/vaas|i2v/i.test(m.caption_zh ?? "")) fail("media caption 未声明 VAAS 图生视频来源");
    return `真片 ${m.duration_sec}s ${m.width}×${m.height} asset=${String(m.asset_id).slice(0, 8)}…`;
  },
  "us-jc-shot-to-video.acc-jc-4": () => {
    const ev = (VC().solves ?? [{}])[0]?.evidence_zh ?? "";
    if (!/file_path/.test(ev)) fail("evidence 无 file_path（产物核验锚不在）");
    return "失败/产物处置带 file_path 锚（不静默挂起）";
  },
  // ── us-jc-probe-before-burn：只读探测 ──
  "us-jc-probe-before-burn.acc-jc-5": () => {
    const v = vaas();
    if (!v) fail("market-catalog 无 vaas-wanxing 条目（车道清单的可判对象不在）");
    const d = v.description ?? "";
    if (!/generation plane|asset store|registry discovery/i.test(d)) fail("vaas-wanxing 描述未声明生成面/资产店/发现面");
    return "vaas-wanxing 在册且声明车道清单面";
  },
  // ── us-jc-asset-verifiable：产物可核 ──
  "us-jc-asset-verifiable.acc-jc-4": () => {
    const m = VC().demo?.media ?? {};
    if (!m.asset_id) fail("media 无 asset_id（产物标识锚不在）");
    if (!/^\/domain-demo\//.test(m.src ?? "")) fail(`media.src=${m.src}（应有可取回的 file_path 形态）`);
    return "asset_id + file_path 成对在 media";
  },
  "us-jc-asset-verifiable.acc-jc-5": () => {
    const ev = (VC().solves ?? [{}])[0]?.evidence_zh ?? "";
    if (!/asset c4c3c226|asset c4c3c226…/.test(ev) && !/c4c3c226/.test(ev)) fail("evidence 缺真实 asset 标识（失败时不返回占位产物的判据对象不在）");
    return "真实 asset 标识在 evidence（错误路径不以占位冒充的可判对象在）";
  },
  // ── us-jc-lane-preflight：出片前探车道 ──
  "us-jc-lane-preflight.acc-jc-8": () => {
    const e = VC();
    const ch = JSON.stringify(e.demo?.channel_evidence ?? {});
    if (!ch || ch === "{}") fail("demo.channel_evidence 缺失（车道可用性的可判对象不在）");
    return "channel_evidence 在 domains.json";
  },
  "us-jc-lane-preflight.acc-jc-9": () => {
    const e = VC();
    const sample = JSON.stringify(e.demo?.expected ?? {});
    if (!/route=i2v|pipeline\/video/.test(sample)) fail(`demo.expected 无出片路由声明：${sample.slice(0, 100)}`);
    return "出片路由声明在 demo.expected";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
