#!/usr/bin/env node
// ── facet cloud：本机调云端能力的命令行入口（ability-cloud-cli/1）──────────────
//
// 为什么单独一个可执行文件：`facet` 主 CLI 要整棵工作区装好才能起（pnpm workspace
// 链接齐全）；而"客户本机调云端能力"这条链只需要 node + fetch + 一对设备密钥。
// 所以这里做成独立入口，主 CLI 装好后转调同一个实现，不需要两套逻辑。
//
//   facet-cloud login  --url https://facet.example.com --token <平台身份>
//   facet-cloud pair   [--name mac-mini]
//   facet-cloud devices
//   facet-cloud grant  --ability phone-farm@1.2.0 --tools tap,screenshot [--quota-calls 100] [--expires 7d]
//   facet-cloud grants
//   facet-cloud revoke --ability phone-farm
//   facet-cloud token  --ability phone-farm@1.2.0 --tools tap [--ttl 120]   # 现换短期令牌
//   facet-cloud decide --ability phone-farm --tool tap
//   facet-cloud wake   --session s1 --ability phone-farm --tool tap
//   facet-cloud release --session s1
//   facet-cloud status
//
// 全局：`--json` 结构化输出；`--url` / `--token` / `FACET_CLOUD_TOKEN` 可临时覆盖；
// 状态文件 `~/.facet/ability-cloud.json`（0600），设备私钥 `~/.facet/ability-cloud-device-key.json`（0600）。
//
// 只做"能不能用"这件事，不做钱：没有价目、没有扣费，只有计量数据（服务端负责）。

import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import path from "node:path";
import os from "node:os";

import {
  AbilityCloudError,
  createAbilityCloudClient,
  inspectPlatformIdentity,
  loadOrCreateDeviceKey,
} from "../../lib/ability-cloud-client.js";
import { planAbilityResidency } from "../../packages/facet-kernel/src/ability-residency-plan.js";

const STATE_SCHEMA = "ability-cloud-state/1";

function homeDir() {
  return process.env.FACET_HOME ? path.dirname(process.env.FACET_HOME) : os.homedir();
}

function statePath() {
  const explicit = process.env.FACET_CLOUD_STATE;
  if (explicit) return explicit;
  return path.join(homeDir(), ".facet", "ability-cloud.json");
}

function keyPathFor(stateFile) {
  return path.join(path.dirname(stateFile), "ability-cloud-device-key.json");
}

function readState(file = statePath()) {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function writeState(state, file = statePath()) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ schema: STATE_SCHEMA, ...state }, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* 非 POSIX 保持原样 */
  }
}

// ── 参数解析（只认本命令声明过的旗标，未知旗标直接用法错误）────────────────
const FLAGS = {
  url: "value",
  token: "value",
  name: "value",
  code: "value",
  label: "value",
  bindings: "value",
  local: "value",
  ability: "value",
  tools: "value",
  ttl: "value",
  "quota-calls": "value",
  expires: "value",
  device: "value",
  session: "value",
  tool: "value",
  args: "value",
  timeout: "value",
  json: "bool",
  help: "bool",
};

function parse(argv) {
  const out = { sub: null, flags: {}, rest: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("-")) {
      if (!out.sub) out.sub = a;
      else out.rest.push(a);
      continue;
    }
    const name = a.replace(/^--?/, "");
    const kind = FLAGS[name];
    if (!kind) throw new AbilityCloudError("usage_unknown_flag", `未知参数：${a}`);
    if (kind === "bool") out.flags[name] = true;
    else {
      const v = argv[i + 1];
      if (v === undefined) throw new AbilityCloudError("usage_missing_value", `${a} 缺少取值`);
      out.flags[name] = v;
      i += 1;
    }
  }
  if (out.flags.help) out.sub = "help";
  return out;
}

function parseAbility(text) {
  if (!text) throw new AbilityCloudError("usage_missing_ability", "缺少 --ability <id[@version]>");
  const [id, version] = String(text).split("@");
  return { id: id.trim(), ...(version ? { version: version.trim() } : {}) };
}

function parseTools(text) {
  if (!text) return undefined;
  return [...new Set(String(text).split(",").map((t) => t.trim()).filter(Boolean))];
}

/** `7d` / `12h` / `30m` / 毫秒时间戳 / ISO 时间 → 毫秒时间戳。 */
function parseExpiry(text, nowMs) {
  if (text === undefined || text === null || text === "") return null;
  const s = String(text).trim();
  const rel = /^(\d+)([smhd])$/.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    const unit = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[rel[2]];
    return nowMs + n * unit;
  }
  if (/^\d+$/.test(s)) return Number(s);
  const parsed = Date.parse(s);
  if (!Number.isFinite(parsed)) throw new AbilityCloudError("usage_bad_expiry", `看不懂的有效期：${s}（用 7d / 12h / 30m 或 ISO 时间）`);
  return parsed;
}

function buildClient(flags, state) {
  const baseUrl = flags.url || process.env.FACET_CLOUD_URL || state.baseUrl;
  const bearer = flags.token || process.env.FACET_CLOUD_TOKEN || state.bearer || null;
  const deviceKey = loadOrCreateDeviceKey({ file: state.keyFile || keyPathFor(statePath()) });
  return {
    client: createAbilityCloudClient({
      baseUrl,
      bearer,
      deviceId: flags.device || state.deviceId || defaultDeviceId(),
      deviceKey,
    }),
    deviceKey,
  };
}

/** 设备 id：机器名 + 稳定后缀，跨进程一致，不随 cwd 变。 */
function defaultDeviceId() {
  // 必须过 facet 配对门的 ^[A-Za-z0-9._-]{1,64}$：冒号会让首登直接 400。
  const host = os.hostname().replace(/[^A-Za-z0-9._-]/g, "-").toLowerCase();
  return `cli-${host}`.slice(0, 64);
}

const HELP = `facet-cloud —— 本机调云端能力

  login    --url <base> [--code <6位绑定码>] [--token <身份>]   首登：绑定码换平台身份（写 0600）
  pair     [--name <显示名>] [--device <id>]       挑战→本机 Ed25519 签名→配对
  devices                                          列本主体的设备
  grant    --ability <id[@ver]> --tools a,b [--quota-calls N] [--expires 7d]
  grants                                           列仍有效的授权
  revoke   --ability <id>                          收回一条授权
  token    --ability <id[@ver]> [--tools a,b] [--ttl 120]   现换短期令牌（≤3600s）
  decide   --ability <id> [--tool t] [--token T]   只裁决，不唤醒（默认用现换的新令牌）
  invoke   --session <id> --ability <id> --tool t [--args JSON] [--timeout ms]  真调用一次（自身即唤醒）
  wake     --session <id> --ability <id> --tool t  只唤醒不执行（门在服务端）
  release  --session <id>                          主动释放槽位
  status                                           登录/设备/授权一看
  report                                           计量报表（只读；不含价目）

常用环境变量：FACET_CLOUD_URL、FACET_CLOUD_TOKEN、FACET_CLOUD_STATE
`;

function emit(flags, obj, human) {
  if (flags.json) console.log(JSON.stringify(obj, null, 2));
  else console.log(human ?? JSON.stringify(obj, null, 2));
}

async function run(argv) {
  const { sub, flags } = parse(argv);
  if (!sub || sub === "help") {
    console.log(HELP);
    return 0;
  }
  const state = readState();

  if (sub === "login") {
    const baseUrl = (flags.url || process.env.FACET_CLOUD_URL || state.baseUrl || "").replace(/\/+$/, "");
    if (!baseUrl) throw new AbilityCloudError("usage_missing_url", "缺少 --url（云端地址）");
    const next = { ...state, baseUrl, keyFile: state.keyFile || keyPathFor(statePath()) };

    // 首登正路：绑定码 → app token（同一个设备公钥换平台身份，不是另造一套钥匙）
    let bearer = flags.token || process.env.FACET_CLOUD_TOKEN || state.bearer || null;
    let email = state.email ?? null;
    let via = bearer ? "既有平台身份" : "没有平台身份（云端会拒：ability_login_required）";
    if (flags.code) {
      const { client } = buildClient({ ...flags, url: baseUrl, token: null }, next);
      const paired = await client.pairWithCode({ code: flags.code, label: flags.label || undefined });
      bearer = paired.token;
      email = paired.email;
      via = `绑定码换取（${email ?? "未知账号"}）`;
    }

    const identity = inspectPlatformIdentity(bearer);
    if (identity.isPlatformIdentity && identity.expired) {
      throw new AbilityCloudError("ability_login_expired", `平台身份已过期（${identity.kind ?? "?"}:${identity.id ?? "?"}），请重新登录`);
    }
    // 登录要真验一次：能列设备才算"登录成功"，否则只是写了一个字符串。
    const { client } = buildClient({ ...flags, url: baseUrl, token: bearer }, next);
    const devices = await client.listDevices();
    writeState({ ...next, bearer, email });
    emit(flags, { ok: true, baseUrl, email, loggedIn: Boolean(bearer), via, devices: devices.devices ?? [] }, [
      `✓ 已记住 ${baseUrl}`,
      `  身份来源：${via}`,
      `  本主体设备 ${devices.count ?? 0} 台`,
    ].join("\n"));
    return 0;
  }

  if (sub === "catalog") {
    const { client } = buildClient(flags, state);
    const out = await client.catalog();
    const list = out.catalog?.abilities ?? [];
    const lines = list.map((a) => {
      const face = a.serviceFace ? `重件·${a.serviceFace}` : "常规";
      const auth = a.eval?.loginRequired === false ? "可匿名" : "需登录";
      return `  ${a.ability.id}@${a.ability.version}  ${face}  驻留 ${a.residency}  ${a.toolCount} 个工具  ${auth}`;
    });
    const skipped = (out.catalog?.skipped ?? []).map((s) => `  - ${s.id ?? "?"}: ${s.code}（${s.reason}）`);
    emit(flags, out, [
      `云端能力 ${out.catalog?.count ?? 0} 个（重件 ${out.catalog?.heavyCount ?? 0} 个）`,
      ...lines,
      ...(skipped.length > 0 ? ["未上目录：", ...skipped] : []),
    ].join("\n"));
    return 0;
  }

  if (sub === "plan") {
    const wanted = String(flags.bindings ?? "").split(",").map((v) => v.trim()).filter(Boolean);
    if (wanted.length === 0) throw new AbilityCloudError("usage_missing_bindings", "缺少 --bindings（要挂载的能力，逗号分隔）");
    const localIds = String(flags.local ?? "").split(",").map((v) => v.trim()).filter(Boolean);
    const { client } = buildClient(flags, state);
    const [catalogOut, grantsOut] = await Promise.all([client.catalog(), client.listGrants().catch(() => ({ grants: [] }))]);
    const bindings = wanted.map((raw) => {
      const at = raw.lastIndexOf("@");
      return at > 0 ? { id: raw.slice(0, at), range: raw.slice(at + 1) } : { id: raw };
    });
    const plan = planAbilityResidency({ bindings, local: localIds, catalog: catalogOut.catalog, grants: grantsOut.grants ?? [] });
    const lines = plan.plan.map((p) => {
      const where = p.mode === "local" ? "本地" : p.mode === "cloud" ? "云端" : "不通";
      const extra = p.mode === "cloud" ? `${p.cloud?.heavy ? "重件·" : ""}${p.requires === "login" ? "需登录" : "免登录"}  ${p.tools?.length ?? 0} 个工具` : p.code ?? "";
      return `  ${p.ability.id}${p.ability.range ? `@${p.ability.range}` : ""}  ${where}  ${extra}${p.mode === "blocked" ? `（${p.reason}）` : ""}`;
    });
    emit(flags, plan, [`挂载 ${plan.plan.length} 个能力：${plan.summary}`, ...lines].join("\n"));
    return 0;
  }

  if (sub === "status") {
    const { client, deviceKey } = buildClient(flags, state);
    const devices = await client.listDevices();
    const grants = await client.listGrants();
    emit(flags, {
      ok: true,
      baseUrl: client.baseUrl,
      deviceId: client.deviceId,
      loggedIn: Boolean(flags.token || process.env.FACET_CLOUD_TOKEN || state.bearer),
      keyFile: deviceKey.file,
      keyCreatedNow: deviceKey.created,
      devices: devices.devices ?? [],
      grants: grants.grants ?? [],
    }, [
      `云端：${client.baseUrl}`,
      `本机设备：${client.deviceId}${deviceKey.created ? "（本次新建密钥）" : ""}`,
      `设备 ${devices.count ?? 0} 台 / 授权 ${grants.grants?.length ?? 0} 条`,
    ].join("\n"));
    return 0;
  }

  const { client, deviceKey } = buildClient(flags, state);

  if (sub === "pair") {
    const out = await client.pair({ name: flags.name || null });
    if (!state.deviceId || state.deviceId !== client.deviceId) writeState({ ...state, deviceId: client.deviceId, keyFile: deviceKey.file, baseUrl: client.baseUrl });
    emit(flags, { ok: true, device: out.device ?? null, deviceId: client.deviceId }, `✓ 已配对：${client.deviceId}`);
    return 0;
  }

  if (sub === "devices") {
    const out = await client.listDevices();
    emit(flags, out, (out.devices ?? []).map((d) => `${d.deviceId}${d.revokedAt ? "（已撤销）" : ""}`).join("\n") || "（还没有设备）");
    return 0;
  }

  if (sub === "grant") {
    const out = await client.setGrant({
      ability: parseAbility(flags.ability),
      tools: parseTools(flags.tools) ?? [],
      quota: flags["quota-calls"] === undefined ? null : { calls: Number(flags["quota-calls"]) },
      expiresAt: parseExpiry(flags.expires, Date.now()),
    });
    emit(flags, out, `✓ 已授权 ${out.grant?.abilityId}：${(out.grant?.tools ?? []).join(" / ")}${out.grant?.expiresAt ? `，至 ${new Date(out.grant.expiresAt).toISOString()}` : "（长期）"}`);
    return 0;
  }

  if (sub === "grants") {
    const out = await client.listGrants();
    emit(flags, out, (out.grants ?? []).map((g) => `${g.abilityId}@${g.version ?? "-"}：${(g.tools ?? []).join(" / ")}`).join("\n") || "（没有授权）");
    return 0;
  }

  if (sub === "revoke") {
    const out = await client.revokeGrant({ abilityId: parseAbility(flags.ability).id });
    emit(flags, out, `✓ 已收回 ${parseAbility(flags.ability).id}`);
    return 0;
  }

  if (sub === "token") {
    const minted = await client.mintToken({
      ability: parseAbility(flags.ability),
      tools: parseTools(flags.tools),
      ttlSec: flags.ttl === undefined ? 300 : Number(flags.ttl),
    });
    emit(flags, minted, minted.token);
    return 0;
  }

  if (sub === "invoke") {
    const ability = parseAbility(flags.ability);
    if (!flags.tool) throw new AbilityCloudError("usage_missing_tool", "缺少 --tool");
    let args = null;
    if (flags.args) {
      try {
        args = JSON.parse(flags.args);
      } catch (err) {
        throw new AbilityCloudError("usage_bad_args", `--args 必须是 JSON：${err.message}`);
      }
    }
    let token = flags.token || null;
    if (!token) {
      const minted = await client.mintToken({ ability, tools: [flags.tool], ttlSec: 120 });
      token = minted.token;
    }
    const out = await client.invoke({
      sessionId: flags.session || `subject:cli`,
      ability,
      tool: flags.tool,
      args,
      token,
      timeoutMs: flags.timeout === undefined ? null : Number(flags.timeout),
    });
    emit(flags, out, JSON.stringify(out.result ?? null, null, 2));
    return 0;
  }

  if (sub === "decide" || sub === "wake") {
    const ability = parseAbility(flags.ability);
    // 没给 --token 就现换一个（令牌短期是常态，不该让用户自己管它什么时候过期）
    let token = flags.token || process.env.FACET_CLOUD_TOKEN_JWT || null;
    if (!token) {
      const minted = await client.mintToken({ ability, tools: flags.tool ? [flags.tool] : undefined, ttlSec: 120 });
      token = minted.token;
    }
    const out =
      sub === "decide"
        ? await client.decide({ ability, tool: flags.tool, token })
        : await client.wake({ sessionId: flags.session, ability, tool: flags.tool, token });
    emit(flags, out, sub === "decide"
      ? `${out.allow ? "✓ 允许" : "✗ 拒绝"}${out.code ? `（${out.code}）` : ""}`
      : `✓ 唤醒：session=${out.lease?.sessionId} slot=${out.lease?.slotId} coldStart=${out.lease?.coldStart}`);
    return 0;
  }

  if (sub === "release") {
    if (!flags.session) throw new AbilityCloudError("usage_missing_session", "缺少 --session");
    const out = await client.releaseWake({ sessionId: flags.session });
    emit(flags, out, `✓ 已释放 ${flags.session}`);
    return 0;
  }

  if (sub === "report") {
    const out = await client.report();
    emit(flags, out);
    return 0;
  }

  throw new AbilityCloudError("usage_unknown_subcommand", `未知子命令：${sub}（facet-cloud --help）`);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (invokedDirectly) {
  run(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      if (err instanceof AbilityCloudError) {
        if (err.code.startsWith("usage_")) {
          console.error(`用法错误：${err.message}`);
          process.exit(2);
        }
        console.error(`✗ ${err.code}${err.status ? `（HTTP ${err.status}）` : ""}：${err.message}`);
        process.exit(1);
      }
      console.error(`✗ ${err?.message || err}`);
      process.exit(1);
    });
}

export { run, parse, parseAbility, parseTools, parseExpiry, readState, writeState, statePath };
