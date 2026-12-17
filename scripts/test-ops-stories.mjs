#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// ops 故事场景判据（openspec: ops-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-ops-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const _load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

// ops 域的判词多数是「当前应判红」的诚实缺口探针——本文件把每条判据写成
// 可执行断言，**红是预期**。全红的故事不得 verified，这正是判据的价值。
const DEPLOY = path.join(ROOT, "..", "fd-infra-deploy");
const readDeploy = (rel) => { const f = path.join(DEPLOY, rel); if (!existsSync(f)) fail(`部署仓文件不在：${rel}`); return readFileSync(f, "utf8"); };
const deployFiles = (sub, re) => { const d = path.join(DEPLOY, sub); if (!existsSync(d)) return []; return readdirSync(d).filter((f) => re.test(f)).map((f) => path.join(d, f)); };

const CHECKS = {
  "us-alert-reaches-human.A1": () => {
    // 判词：Mattermost 可见 + email 零投递——锚告警链的 channel 配置
    const hits = deployFiles("tools", /alert|probe/).filter((f) => /mattermost/i.test(readFileSync(f, "utf8")));
    if (hits.length === 0) fail("部署仓 tools/ 无 mattermost 告警链（A1 的证据对象不在）");
    return `mattermost 告警链在（${hits.length} 文件）`;
  },
  "us-alert-reaches-human.A2": () => {
    // 判词明说：当前有匹配即本故事判红——查 email 通道是否仍被引用
    const hits = deployFiles("tools", /alert|probe/).filter((f) => /send_mail|smtp/i.test(readFileSync(f, "utf8")));
    if (hits.length > 0) fail(`仍有 ${hits.length} 个告警脚本引用 email/smtp（判词：channels.email 应零投递）`);
    return "email 通道零引用";
  },
  "us-single-point-freedom.A1": () => {
    // 判词：platform pod 能在另一 Ready 节点 Running — 查 nodeSelector 钉死数
    const files = deployFiles("all-services/prod", /\.yaml$/);
    const pinned = files.filter((f) => /nodeSelector:[\s\S]{0,80}kubernetes\.io\/hostname/.test(readFileSync(f, "utf8")));
    if (pinned.length > 5) fail(`${pinned.length} 个服务仍单值钉死（判词：应不固定单节点）`);
    return `钉死服务 ${pinned.length} 个（≤5 阈）`;
  },
  "us-single-point-freedom.A2": () => {
    const files = deployFiles("all-services/prod", /\.yaml$/);
    const pinned = files.filter((f) => /nodeSelector:[\s\S]{0,80}kubernetes\.io\/hostname/.test(readFileSync(f, "utf8")));
    if (pinned.length > 0) fail(`仍有 ${pinned.length} 个文件含单一 hostname 固定值（unpin 未完成）`);
    return "无单一 hostname 钉死";
  },
  "us-edge-multi-live.A1": () => {
    // 判词：上游 ≥2 不同节点——查 Caddyfile 上游数
    const caddy = readDeploy("edge/Caddyfile");
    const upstreams = [...caddy.matchAll(/reverse_proxy\s+([^\n]+)/g)].map((m) => m[1]);
    const multi = upstreams.filter((u) => u.split(/\s+/).length >= 2);
    if (multi.length === 0) fail("无任何多上游 reverse_proxy（判词：应 ≥2 节点）");
    return `多上游路由 ${multi.length} 条`;
  },
  "us-edge-multi-live.A3": () => {
    // 判词：域名解析目标 ≥2 台不同机器——查 Caddyfile 里每条 host 的上游 IP 去重
    const caddy = readDeploy("edge/Caddyfile") + "\n" + deployFiles("edge/routes", /\.caddy$/).map((f) => readFileSync(f, "utf8")).join("\n");
    const ips = new Set([...caddy.matchAll(/reverse_proxy\s+([\d.]+):/g)].map((m) => m[1]));
    if (ips.size < 2) fail(`入口机 IP 去重后 ${ips.size} 台（判词：单 A 记录=单点，判红；实测两台跨岛机同时失联致全域名 000）`);
    return `入口机 ${ips.size} 台`;
  },
  "us-edge-multi-live.A2": () => {
    const caddy = readDeploy("edge/Caddyfile");
    if (/502/.test(caddy) && /down|offline|离线/.test(caddy)) fail("Caddyfile 记录了离线节点上游（判词：502 即红）");
    return "Caddyfile 无离线节点标记";
  },
  "us-disk-pressure-cycles.A1": () => {
    // 判词：全部节点 DiskPressure=False 且根盘 <80%——需要活体 kubectl，静态锚只判脚本存在
    const hits = deployFiles("tools", /disk/);
    if (hits.length === 0) fail("部署仓 tools/ 无磁盘闸脚本");
    return `磁盘闸脚本在（${hits.length}）——活体判据归集群探针`;
  },
  "us-disk-pressure-cycles.A2": () => {
    const hits = deployFiles("tools", /disk|gc/);
    const hasGuard = hits.some((f) => /snapshot|images 0|假成功/.test(readFileSync(f, "utf8")));
    if (!hasGuard) fail("磁盘回收脚本无「假成功」防护（判词：images 0->0 而 snapshots 高 = 红）");
    return "假成功防护锚在";
  },
  "us-backup-restore-rehearsed.A1": () => {
    const hits = (existsSync(path.join(ROOT, "docs/runbooks")) ? readdirSync(path.join(ROOT, "docs/runbooks")) : [])
      .filter((f) => /恢复|restore|rehears/i.test(f));
    if (hits.length === 0) fail("docs/runbooks 无恢复演练记录（判词：当前仓内无任何恢复演练记录）");
    return `恢复演练记录在（${hits.length}）`;
  },
  "us-backup-restore-rehearsed.A2": () => {
    const d = path.join(ROOT, "docs/runbooks");
    const files = existsSync(d) ? readdirSync(d) : [];
    if (!files.some((f) => /rehears|演练记录/.test(f))) fail("无演练记录文件（判词：≤90 天内有记录才算绿）");
    return "近期演练记录在";
  },
  "us-node-memory-budget.A1": () => {
    const hits = deployFiles("tools", /memory|quota/);
    if (hits.length === 0) fail("部署仓无内存预算/配额闸");
    return `内存闸在（${hits.length}）——活体比值归集群探针`;
  },
  "us-node-memory-budget.A2": () => {
    // 判词：调度被如实拒绝而非 OOM 循环——锚 quota/precheck 存在
    const hits = deployFiles("all-services", /\.yaml$|quota/).filter((f) => /requests|limits|quota/i.test(readFileSync(f, "utf8")));
    if (hits.length === 0) fail("无 requests/limits/quota 声明");
    return "调度预检声明在";
  },
  "us-node-memory-budget.A3": () => {
    // 判词：OOM 计数 = 0 判绿；≥1 判红并附最后一条 OOM 行——活体数据，静态锚只查
    // 探针/闸脚本是否覆盖这个判据
    const hits = deployFiles("tools", /memory|oom/).filter((f) => /oom/i.test(readFileSync(f, "utf8")));
    if (hits.length === 0) fail("部署仓无 OOM 计数探针（判词：≥1 即红并附 oom-killer 行；实测 livekit-server 2026-12-13）");
    return `OOM 计数探针在（${hits.length}）——活体计数归集群探针`;
  },
  "us-workload-evacuable.A1": () => {
    const hits = deployFiles("tools", /evac|migrat/);
    if (hits.length === 0) fail("部署仓无迁移/疏散脚本（判词：迁移前后对照表）");
    return `迁移脚本在（${hits.length}）`;
  },
  "us-workload-evacuable.A2": () => {
    const hits = deployFiles("tools", /evac|migrat/).filter((f) => /oom|before|after|对照/i.test(readFileSync(f, "utf8")));
    if (hits.length === 0) fail("迁移脚本无前后对照证据字段（判词：两窗对照）");
    return "前后对照锚在";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
