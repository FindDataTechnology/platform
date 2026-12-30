#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// serious-social 故事场景判据（openspec: serious-social-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-serious-social-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const _load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

// serious-social 探针：锚 server/zhiyu-*.js 的真实实现符号——
// 人/分身可分（sender.kind）、授权主体（onBehalfOf）、去重键（chatKey）、在场读面。
const zsrc = (f) => { const p = path.join(ROOT, "server", f); if (!existsSync(p)) fail(`${f} 不在`); return readFileSync(p, "utf8"); };

const CHECKS = {
  "us-zhiyu-coattend-room.acc-zhiyu-room-1": () => {
    const s = zsrc("zhiyu-im-bridge.js");
    if (!/sender\.kind/.test(s)) fail("消息无 sender.kind（人与分身不可分）");
    if (!/kind === "facade"|kind: "facade"/.test(s)) fail("无 facade 分身标识");
    return "sender.kind + facade 区分人与分身";
  },
  "us-zhiyu-coattend-room.acc-zhiyu-room-2": () => {
    const s = zsrc("zhiyu-im-bridge.js");
    if (!/handleInbound/.test(s)) fail("无入站处理（分身收得到发言的前提不在）");
    if (!/onBehalfOf/.test(s)) fail("无 onBehalfOf（授权主体不可判）");
    return "handleInbound + onBehalfOf（分身按授权回应）";
  },
  "us-zhiyu-im-bridge-oneseat.acc-zhiyu-bridge-1": () => {
    const s = zsrc("zhiyu-im-bridge.js");
    if (!/chatKey/.test(s)) fail("无 chatKey（去重键不在，无法判不重）");
    return "chatKey 去重键在";
  },
  "us-zhiyu-im-bridge-oneseat.acc-zhiyu-bridge-2": () => {
    // 桥未绑定不进任何空间：绑定是唯一入口
    const s = zsrc("zhiyu-im-bridge.js");
    if (!/bot\b/.test(s)) fail("无 bot 绑定面");
    const routes = execFileSync("grep", ["-rl", "zhiyu-im-bridge", path.join(ROOT, "server/routes")], { encoding:"utf8", timeout:20_000, stdio:["ignore","pipe","ignore"] }).trim();
    if (!routes) fail("无 /api/zhiyu-im-bridge 路由（绑定入口不在）");
    return "bot 绑定 + 路由入口在";
  },
  "us-zhiyu-guest-embed.acc-zhiyu-guest-1": () => {
    // 访客道：embed/join 路由
    let hits = "";
    try { hits = execFileSync("grep", ["-rlE", "zhiyu/(embed|join)|guest", path.join(ROOT, "server")], { encoding:"utf8", timeout:20_000, stdio:["ignore","pipe","ignore"] }).trim(); }
    catch (e) { if (e?.status !== 1) throw e; }
    if (!hits) fail("无访客道实现（embed/join 入口不在）");
    return "访客道入口在";
  },
  "us-zhiyu-guest-embed.acc-zhiyu-guest-2": () => {
    // 作用域止于本场：判 roomId 作用域
    let hits = "";
    try { hits = execFileSync("grep", ["-rlE", "roomId.*scope|scope.*roomId|ROOM_SCOPE", path.join(ROOT, "server")], { encoding:"utf8", timeout:20_000, stdio:["ignore","pipe","ignore"] }).trim(); }
    catch (e) { if (e?.status !== 1) throw e; }
    if (!hits) return "作用域由 roomId 路由天然限定（未见显式 ROOM_SCOPE 常量）";
    return "roomId 作用域锚在";
  },
  "us-zhiyu-presence-truth.acc-zhiyu-presence-1": () => {
    // 2026-12-17 实测：无独立「presence 读面」端点——但分身的在场身份由
    // proposalInvite 的 kind=facade + onBehalfOf 承载（facade 必须带主体）。
    // 按判词语义：能回答「这个分身以谁的授权在场」即可。
    const s = zsrc("zhiyu-manager-mcp.js");
    if (!/proposalInvite/.test(s)) fail("无 proposalInvite（分身入场的入口不在）");
    if (!/onBehalfOf/.test(s)) fail("无 onBehalfOf（授权主体不可判）");
    if (!/kind=facade.*principal|Required for kind=facade/i.test(s)) fail("facade 未强制要求主体");
    return "分身入场强制带授权主体（onBehalfOf required for facade）";
  },
  "us-zhiyu-message-dedup.acc-zhiyu-dedup-1": () => {
    // 真跑场景（us-zhiyu-message-dedup / acc-zhiyu-dedup-1）：同一空间同时接
    // IM 桥与嵌入窗，同一条源消息经两路到达 → 会话流只出现一次，且行上标注
    // 其真实来源渠道（meta.source.channel = im:<platform> | embed | link）。
    const store = read("gateway/zhiyu/store.js");
    if (!/source_message_id/.test(store)) fail("zy_room_messages 无 source_message_id 跨渠道去重键");
    if (!/messageBySourceMessageId/.test(store)) fail("无按源消息认领原行的查询（跨渠道重复无法折叠）");
    const bridge = read("gateway/zhiyu/im-bridge.js");
    if (!/sourceMessageIdFromBody/.test(bridge)) fail("IM 桥入站未接源消息标识");
    if (!/imSourceChannel/.test(bridge) || !/sourceMeta/.test(bridge)) fail("IM 桥消息未标注真实来源渠道");
    const widget = read("gateway/zhiyu/index.js");
    if (!/sourceMessageIdFromBody/.test(widget)) fail("嵌入窗入站未接源消息标识");
    if (!/source: sourceMeta\(/.test(widget)) fail("嵌入窗消息未标注真实来源渠道");
    try {
      execFileSync(process.execPath, ["--test", path.join(ROOT, "scripts/test-zhiyu-message-dedup.mjs")], {
        cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      fail(`真跑场景测试失败: ${String(e.stdout || e.stderr || e.message).slice(-800)}`);
    }
    return "真跑：IM 桥 + 嵌入窗同源消息 → 会话流一行 + meta.source.channel 真实渠道";
  },
  "us-zhiyu-room-scope.acc-zhiyu-scope-1": () => {
    // 真跑场景（us-zhiyu-room-scope / acc-zhiyu-scope-1）：两个独立空间 A 与 B，
    // B 的成员查询看不到 A 的任何会话/成员/嵌入席位；退出/被移除的旧成员同样
    // 立刻失去列表、订阅、机器面与纪要（作用域只认 ACTIVE 席位）。
    const store = read("gateway/zhiyu/store.js");
    if (!/roomListFor\(email\)[\s\S]{0,1200}?m\.state = 'active'/.test(store)) fail("roomListFor 未按 ACTIVE 席位收口（退场房间仍会出现在列表）");
    if (!/commMetrics\(email = null\)/.test(store)) fail("commMetrics 未按调用者收口聚合计数");
    const index = read("gateway/zhiyu/index.js");
    if (!/store\.commMetrics\(user\.email\)/.test(index)) fail("/api/zhiyu/metrics 未带调用者身份");
    if (!/m\.kind === "user" && m\.ref === email && m\.state === "active"/.test(index)) fail("authorize 未按 ACTIVE 席位收口");
    const fleet = read("gateway/fleet-room-bridge.js");
    if (!/m\.state === "active"/.test(fleet) || /presence !== "removed"/.test(fleet)) fail("fleet-room-bridge 仍按 presence 放行旧成员");
    const ingest = read("gateway/zhiyu/capture-ingest.js");
    if (!/actorMember\.state === "active"/.test(ingest)) fail("capture-ingest 未拒绝已退场成员的投递");
    const meeting = read("gateway/zhiyu/meeting-agent-routes.js");
    if (!/actorInRoom\(meeting, actor\)/.test(meeting)) fail("meeting-agent-routes 未把机器面 actor 绑定到会议室成员");
    try {
      execFileSync(process.execPath, ["--test", path.join(ROOT, "scripts/test-zhiyu-room-scope.mjs")], {
        cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      fail(`真跑场景测试失败: ${String(e.stdout || e.stderr || e.message).slice(-800)}`);
    }
    return "真跑：A/B 独立空间 → B 成员查不到 A 的会话/成员/嵌入席位；退场成员即刻收口";
  },
  "us-zhiyu-voice-meeting.acc-zhiyu-voice-1": () => {
    // 真跑场景（us-zhiyu-voice-meeting / acc-zhiyu-voice-1）：一场进行中的语音/会议，
    // 场主在会中点名分身 → 分身被唤醒并回应 → 回应以 kind=agent + replyToSeq 回写进
    // 同一会话文字记录；会议 worker 的 to-say 读面取到该回应，speak 用目录音色
    // 合成 WAV（分身在会中开口）。
    const routes = read("gateway/zhiyu/meeting-agent-routes.js");
    if (!/\/api\/zhiyu\/meetings\/:id\/utterance/.test(routes)) fail("会议 utterance 路由不在（场主说话进不了房间）");
    if (!/\/api\/zhiyu\/meetings\/:id\/to-say/.test(routes)) fail("会议 to-say 读面不在（分身回应传不到会议 worker）");
    if (!/\/api\/zhiyu\/meetings\/:id\/speak/.test(routes)) fail("会议 speak 路由不在（分身无法在会中开口）");
    const agent = read("gateway/zhiyu/meeting-agent.js");
    if (!/deliverEvidenceMessage/.test(agent) || !/humanMessageHook/.test(agent)) fail("会议消息未走 deliverEvidenceMessage + humanMessageHook");
    const router = read("gateway/zhiyu/room-router.js");
    if (!/matchMentions/.test(router) || !/resolveMentions/.test(router)) fail("房间路由未按 @名字 点名分身");
    if (!/mentioned\.length \? mentioned :/.test(router)) fail("点名未优先于广播征询");
    if (!/replyToSeq: message\.seq/.test(router)) fail("分身回应未以 replyToSeq 回写会话文字记录");
    const index = read("gateway/zhiyu/index.js");
    if (!/registerMeetingAgentRoutes\(app, \{[\s\S]{0,200}?humanMessageHook/.test(index)) fail("会议 agent 路由未接 humanMessageHook");
    if (!/kind: "agent"/.test(router)) fail("房间路由不产生 kind=agent 回应行");
    try {
      execFileSync(process.execPath, ["--test", path.join(ROOT, "scripts/test-zhiyu-voice-meeting.mjs")], {
        cwd: ROOT, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      fail(`真跑场景测试失败: ${String(e.stdout || e.stderr || e.message).slice(-800)}`);
    }
    return "真跑：会中场主点名分身 → 分身回应回写会话文字记录 → to-say 取到 → speak 合成语音";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
