#!/usr/bin/env node
// 云端托管能力的端到端冒烟：同一个 ability/1，挂在本地 cell 与万星会话面上，
// 语义必须逐项等价；service 面与访问门必须 fail-closed。
//
// 用法：node scripts/ability-hosting-demo.mjs        （等价判定 + 访问门）
//       node scripts/ability-hosting-demo.mjs --drift（故意漂移一个工具，看闸门是否拦住）
//
// 退出码：0 = 预期全部成立；1 = 有不成立的断言（CI 可当门禁用）。

import { abilityDigest, abilitySurfaceSummary, validateAbilityManifest } from "../packages/facet-kernel/src/ability.js";
import { hostProfileSupports } from "../packages/facet-kernel/src/ability-host-profile.js";
import { buildParityReport } from "../packages/facet-kernel/src/ability-parity.js";
import { serviceAsAbilityEndpoint, validateAbilityService } from "../packages/facet-kernel/src/ability-service.js";
import { buildDeployStamp, verifyDeployStamp } from "../lib/ability-deploy-stamp.js";
import { decideAbilityAccess } from "../lib/ability-access.js";
import { mintAbilityToken } from "../lib/ability-access-token.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { efficiencyMetrics, normalizeMeteringSample, recomputeUsage } from "../lib/ability-metering.js";

const drift = process.argv.includes("--drift");
const NOW = 1_767_225_600;
const SECRET = "demo-secret";

const manifest = {
  schema: "ability/1",
  id: "phone-farm-ops",
  name: "手机农场操作",
  description: "在真实设备上执行点击、截图与流程回放",
  version: "1.2.0",
  contract: {
    input: "目标 App、操作脚本或自然语言指令",
    output: "截图、结构化执行结果与失败原因",
    boundary: "只在被授权设备上操作，不代持账号密码",
  },
  skills: [{ name: "device-ops", content: "先截图确认当前界面，再执行点击；失败三次即停止并报错。" }],
  toolkit: [{ id: "device", name: "device", tools: ["tap", "screenshot", "replay", "device_info"] }],
  host_mount: {
    theme: "host.theme",
    i18n: "host.i18n",
    auth: "host.auth",
    tenancy: "host.tenancy",
    router: "host.router",
  },
};

const toolSurface = manifest.toolkit.map((t) => ({ name: t.name, tools: t.tools }));
const mount = {
  digest: abilityDigest(manifest),
  contract: manifest.contract,
  toolSurface,
  promptSegment: manifest.skills.map((s) => s.content).join("\n"),
  scenarioStructure: ["确认设备", "截图确认界面", "执行操作", "回读结果"],
};

const localCell = {
  mountModes: ["resident", "spawn"],
  isolation: "cell",
  egress: "declared-only",
  warmPool: "cold",
  redundancy: "none",
  channelRouting: "stable",
  releaseLag: "days",
};
const wanxingPool = {
  ...localCell,
  mountModes: ["service", "spawn"],
  isolation: "pod",
  warmPool: "warm",
  redundancy: "multi-node",
  channelRouting: "canary",
  releaseLag: "seconds",
};

const service = {
  schema: "ability-service/1",
  resourceProfile: "device",
  endpoint: { name: "device-farm", transport: "http", authRef: "svc.device-farm" },
  auth: "device-identity",
  tools: [{ name: "tap", quota: { rpm: 60 } }, { name: "screenshot" }, { name: "device_info" }],
  residency: { mode: "on-demand", warm: "warm", idleReleaseSec: 120 },
  dataBoundary: { residency: "tenant", exportMode: "results-only" },
  metering: ["call", "duration", "egress"],
  degrade: { mode: "degraded", degradedTools: ["screenshot"] },
};

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "　PASS" : "　FAIL"}  ${name}${detail ? `　—　${detail}` : ""}`);
};

// 1) 制品本身先过发布门禁
const manifestCheck = validateAbilityManifest(manifest);
check("ability/1 清单通过发布校验", manifestCheck.ok, manifestCheck.ok ? abilitySurfaceSummary(manifest).surfaces.join("+") : JSON.stringify(manifestCheck.errors));

// 2) 宿主档案：缺省即不支持
const localNeeds = hostProfileSupports(localCell, { isolation: "cell", mountModes: "resident" });
const poolNeeds = hostProfileSupports(wanxingPool, { isolation: "pod", warmPool: "warm", redundancy: "multi-node" });
check("本地 cell 声明了 resident+cell", localNeeds.ok);
check("万星池声明了 pod+warm+multi-node", poolNeeds.ok);
check("本地未声明 service 面即为不支持（不猜默认）", hostProfileSupports(localCell, { mountModes: "service" }).ok === false,
  hostProfileSupports(localCell, { mountModes: "service" }).missing.map((m) => `${m.field}:${m.reason}`).join(","));

// 3) 等价闸门
const drifted = drift
  ? { ...mount, toolSurface: [{ name: "device", tools: ["tap", "screenshot", "replay"] }] }
  : mount;
const report = buildParityReport({
  baseline: { kernelVersion: "2.1.0", mount },
  hosts: [
    { id: "local-cell", kernelVersion: "2.1.0", transport: "stdio", mount },
    { id: "wanxing-pool", kernelVersion: "2.1.0", transport: "http", mount: drifted, enhancement: [{ field: "latency", note: "warm 命中，冷启 0 次" }] },
  ],
});
const expectParity = !drift;
check(`等价判定 = ${report.verdict}（预期 ${expectParity ? "parity" : "blocked"}）`, report.verdict === (expectParity ? "parity" : "blocked"),
  report.hosts.map((h) => `${h.id}:${h.status}${h.diffs.length ? `(${h.diffs.map((d) => d.tool ? `${d.server}.${d.tool}` : d.field).join(" ")})` : ""}`).join("  "));

// 3.5) 部署戳：内核版本、digest、宿主档案三样任一不符即拒跑
const stamp = buildDeployStamp({ ability: { id: manifest.id, version: manifest.version, digest: mount.digest }, kernelVersion: "2.1.0", hostProfile: wanxingPool });
check("万星池部署戳通过校验", stamp.ok && verifyDeployStamp(stamp.stamp, { ability: { id: manifest.id, version: manifest.version, digest: mount.digest }, kernelVersion: "2.1.0", hostProfile: wanxingPool }).ok);
check("把该制品放到本地 cell（无 pod/warm 声明）即拒跑", verifyDeployStamp(stamp.stamp, { ability: { id: manifest.id, version: manifest.version, digest: mount.digest }, kernelVersion: "2.1.0", hostProfile: localCell }).code === "ability_host_profile_mismatch");
check("内核版本不锁步即拒跑", verifyDeployStamp(stamp.stamp, { ability: { id: manifest.id, version: manifest.version, digest: mount.digest }, kernelVersion: "2.2.0", hostProfile: wanxingPool }).code === "ability_kernel_mismatch");

// 4) service 面：重型资源必须带门
const serviceCheck = validateAbilityService(service);
check("service 声明通过校验", serviceCheck.ok, JSON.stringify(serviceAsAbilityEndpoint(service)));
check("内联凭据被拒", validateAbilityService({ ...service, endpoint: { ...service.endpoint, token: "sk-live" } }).errors[0]?.code === "ABILITY_SERVICE_SECRET_INLINE");
check("device 面暴露 shell 被拒", validateAbilityService({ ...service, tools: [{ name: "shell" }] }).errors[0]?.code === "ABILITY_SERVICE_UNSAFE_TOOL");
check("重型面匿名被拒", validateAbilityService({ ...service, auth: "none" }).errors[0]?.code === "HEAVY_REQUIRES_IDENTITY");

// 5) 访问门：未登录 → 登录 → 软配额
const ability = { id: manifest.id, version: manifest.version, digest: mount.digest };
const anon = decideAbilityAccess({ ability, service, now: NOW, tool: "tap" });
check("未配对设备调用云端能力 → ability_login_required", anon.allow === false && anon.code === "ability_login_required", anon.code ?? "");

const { token } = mintAbilityToken({
  scope: { tenant: "tenant-a", sub: { type: "device", id: "dev-1" }, abilities: [{ id: manifest.id, version: manifest.version, digest: mount.digest, tools: ["tap", "screenshot"] }], quota: { calls: 2, seconds: 600 } },
  secret: SECRET,
  now: NOW,
});
const device = { id: "dev-1", pairedAt: NOW - 3600 };
const grant = { abilityId: manifest.id, tools: ["tap", "screenshot", "device_info"] };

const ok = decideAbilityAccess({ ability, service, device, token, secret: SECRET, now: NOW, grant, tool: "tap" });
check("已登录 + 收窄令牌 + 授权内工具 → 放行", ok.allow === true && ok.code === null, ok.decision.subject ?? "");

const outside = decideAbilityAccess({ ability, service, device, token, secret: SECRET, now: NOW, grant, tool: "device_info" });
check("令牌没写的工具 → ability_tool_not_granted（令牌是上限）", outside.allow === false && outside.code === "ability_tool_not_granted", outside.code ?? "");

const soft = decideAbilityAccess({ ability, service, device, token, secret: SECRET, now: NOW, grant: { ...grant, quota: { calls: 2 } }, usage: { calls: 9 }, tool: "tap" });
check("超软配额只限速不拦调用", soft.allow === true && soft.limited === true && soft.code === "ability_quota_soft_limited", soft.code ?? "");

// 6) 计量：同一 trace 重放只算一次；效率指标在分母缺失时不出数（不编造）
const store = createMemoryCloudAccessStore();
const sampleBody = {
  traceId: "trace-1",
  subject: "dev-1",
  tenant: "tenant-a",
  abilityId: manifest.id,
  version: manifest.version,
  mode: "cloud",
  residency: "on-demand",
  status: "ok",
  durationMs: 900,
  warmHit: true,
};
const first = normalizeMeteringSample(sampleBody);
store.recordMeteringSample(first.sample);
const replay = normalizeMeteringSample(sampleBody);
const dup = store.recordMeteringSample(replay.sample);
store.recordMeteringSample(normalizeMeteringSample({ ...sampleBody, traceId: "trace-2", durationMs: 300, warmHit: false }).sample);
const usage = recomputeUsage(store.listMeteringSamples({ subject: "dev-1" }));
check("同一 trace 重放不重复计账", dup === null && usage.totals.calls === 2, `calls=${usage.totals.calls}`);
check("温启动命中率按样本复算", usage.totals.warmHitRate === 0.5, String(usage.totals.warmHitRate));

const eff = efficiencyMetrics({
  cloud: { activeSeconds: usage.totals.durationMs / 1000, provisionedSlotSeconds: 120, warmHits: usage.totals.warmHits, coldStarts: usage.totals.warmMisses, provisionedUnits: 120 },
  local: { provisionedUnits: 43200 },
});
check("云上池化资源账可算（R = 本机常驻 / 云侧占用）", eff.ok === true && eff.metrics.R === 360, eff.ok ? `R=${eff.metrics.R}` : eff.missing.join(","));
const incomplete = efficiencyMetrics({ cloud: { activeSeconds: 10, provisionedSlotSeconds: 0, warmHits: 0, coldStarts: 0, provisionedUnits: 1 }, local: { provisionedUnits: 100 } });
check("分母缺失/为零时不编造数字", incomplete.ok === false && incomplete.code === "ability_metrics_incomplete", (incomplete.missing ?? []).join(","));

// 7) 授权五元组：写进去能读到，收回之后立刻不存在（不等任何 TTL）
store.setGrant({ subject: "dev-1", abilityId: manifest.id, version: manifest.version, digest: mount.digest, tools: ["tap", "tap", "screenshot"], quota: { calls: 100 } });
const written = store.getGrant({ subject: "dev-1", abilityId: manifest.id });
check("授权写入按工具去重并保留额度", written && written.tools.length === 2 && written.quota.calls === 100, written ? written.tools.join("+") : "null");
store.revokeGrant({ subject: "dev-1", abilityId: manifest.id });
check("收回授权后读侧立即为空（不等 TTL）", store.getGrant({ subject: "dev-1", abilityId: manifest.id }) === null, "revoked");

const failed = results.filter((r) => !r.ok);
console.log(`\n${drift ? "[漂移模式] " : ""}${results.length - failed.length}/${results.length} 项成立`);
process.exit(failed.length === 0 ? 0 : 1);
