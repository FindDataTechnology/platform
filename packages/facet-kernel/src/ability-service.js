// ── Ability service face (ability-service/1) ────────────────────────────────
//
// 第五类交付面：ADR-0038 的 contract / toolkit / components / dashboard 之外，
// 有些能力**只能**跑在别处——一台真手机、一台真电脑、几十 GB 的库、要跑几小时
// 的批处理。它们的交付面不是「再装一次」，而是「一条被约束的服务声明」：
// 资源画像、窄工具面、数据边界、驻留档、失败语义、计量项。
//
// 这里的校验是 fail-closed 的发布门禁：声明不全的能力不许上线，声明越权的能力
// （内联凭据、整库导出、device 暴露 shell）直接拒绝。

export const ABILITY_SERVICE_SCHEMA = "ability-service/1";

/** 三类重型资源画像。三者的失败语义与降级面不同，不能合并成「远程」。 */
export const SERVICE_RESOURCE_PROFILES = Object.freeze(["device", "data", "batch"]);

export const SERVICE_TRANSPORTS = Object.freeze(["http", "http-stream"]);

export const SERVICE_RESIDENCY_MODES = Object.freeze(["on-demand", "resident", "scheduled"]);

export const SERVICE_WARM_LEVELS = Object.freeze(["hot", "warm", "cold"]);

export const SERVICE_EXPORT_MODES = Object.freeze(["none", "results-only"]);

export const SERVICE_METERING_ITEMS = Object.freeze(["call", "duration", "egress", "storage"]);

/** 声明里出现这些键 = 试图把凭据写进制品，一律拒绝（必须 `authRef` 引用）。 */
const SECRET_KEYS = new Set(["authorization", "authorizationheader", "token", "accesstoken", "secret", "password", "apikey", "api_key", "bearer"]);

/** device 面只允许窄工具：这些名字等于把整台机器的 root 交出去。 */
const UNSAFE_DEVICE_TOOLS = new Set(["shell", "exec", "run_command", "bash", "sh", "cmd", "powershell", "pty", "sudo", "terminal"]);

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * 校验 service 声明。返回 `{ ok, errors }`；错误带 `code`，必要时带 `entry`。
 */
export function validateAbilityService(service) {
  const errors = [];
  const fail = (error, code, entry) => errors.push({ error, code, ...(entry ? { entry } : {}) });
  if (!isObj(service)) return { ok: false, errors: [{ error: "service face must be an object", code: "ABILITY_SERVICE_INVALID" }] };

  if (service.schema !== ABILITY_SERVICE_SCHEMA) {
    fail(`service.schema must be "${ABILITY_SERVICE_SCHEMA}"`, "ABILITY_SERVICE_SCHEMA");
  }
  if (!SERVICE_RESOURCE_PROFILES.includes(service.resourceProfile)) {
    fail(`unknown resourceProfile "${service.resourceProfile}"`, "ABILITY_SERVICE_RESOURCE_PROFILE");
  }

  // 端点：只允许名字 + 传输 + 凭据引用；凭据本体不许进制品。
  const endpoint = isObj(service.endpoint) ? service.endpoint : null;
  if (!endpoint) {
    fail("service.endpoint is required", "ABILITY_SERVICE_ENDPOINT");
  } else {
    if (!endpoint.name) fail("service.endpoint.name is required", "ABILITY_SERVICE_ENDPOINT");
    if (!SERVICE_TRANSPORTS.includes(endpoint.transport)) {
      fail(`unknown endpoint transport "${endpoint.transport}"`, "ABILITY_SERVICE_TRANSPORT");
    }
    for (const key of Object.keys(endpoint)) {
      if (SECRET_KEYS.has(key.toLowerCase())) {
        fail(`endpoint must reference credentials, not embed "${key}"`, "ABILITY_SERVICE_SECRET_INLINE", "endpoint");
      }
    }
  }

  // 身份：重型面的身份不是选项。
  if (service.auth !== "device-identity") {
    fail("heavy service faces must declare auth=device-identity", "HEAVY_REQUIRES_IDENTITY", "auth");
  }

  // 工具面：必须有清单，且 device 面不得含裸 shell。
  if (!Array.isArray(service.tools) || service.tools.length === 0) {
    fail("service.tools must declare a narrow tool surface", "ABILITY_SERVICE_TOOLS");
  } else {
    for (const tool of service.tools) {
      if (!isObj(tool) || !tool.name) {
        fail("each service tool needs a name", "ABILITY_SERVICE_TOOLS", "tools");
        continue;
      }
      if (service.resourceProfile === "device" && UNSAFE_DEVICE_TOOLS.has(String(tool.name).toLowerCase())) {
        fail(`device face must not expose "${tool.name}"`, "ABILITY_SERVICE_UNSAFE_TOOL", String(tool.name));
      }
      if (tool.quota !== undefined && !isObj(tool.quota)) {
        fail(`tool "${tool.name}" quota must be an object`, "ABILITY_SERVICE_QUOTA", String(tool.name));
      }
    }
  }

  // 驻留档：三档之一，不是二元。
  const residency = isObj(service.residency) ? service.residency : null;
  if (!residency) {
    fail("service.residency is required", "ABILITY_SERVICE_RESIDENCY");
  } else {
    if (!SERVICE_RESIDENCY_MODES.includes(residency.mode)) {
      fail(`unknown residency mode "${residency.mode}"`, "ABILITY_SERVICE_RESIDENCY", "residency");
    }
    if (residency.warm !== undefined && !SERVICE_WARM_LEVELS.includes(residency.warm)) {
      fail(`unknown warm level "${residency.warm}"`, "ABILITY_SERVICE_RESIDENCY", "residency");
    }
  }

  // 数据边界：data 面默认不出原始行，声明 exporting 原始行即拒绝。
  const boundary = isObj(service.dataBoundary) ? service.dataBoundary : null;
  if (!boundary) {
    fail("service.dataBoundary is required", "ABILITY_SERVICE_DATA_BOUNDARY");
  } else {
    if (!SERVICE_EXPORT_MODES.includes(boundary.exportMode)) {
      fail(`unknown exportMode "${boundary.exportMode}"`, "ABILITY_SERVICE_DATA_BOUNDARY", "dataBoundary");
    }
    if (service.resourceProfile === "data" && boundary.exportMode !== undefined && boundary.exportMode !== "none" && boundary.exportMode !== "results-only") {
      fail("data face may not export raw rows", "ABILITY_DATA_EXPORT_FORBIDDEN", "dataBoundary");
    }
  }

  // 计量项：只声明采集什么，不在这一层定价。
  if (service.metering !== undefined) {
    if (!Array.isArray(service.metering)) {
      fail("service.metering must be an array", "ABILITY_SERVICE_METERING", "metering");
    } else {
      for (const item of service.metering) {
        if (!SERVICE_METERING_ITEMS.includes(item)) fail(`unknown metering item "${item}"`, "ABILITY_SERVICE_METERING", "metering");
      }
    }
  }

  // 降级：必须声明失败时是 fail-closed 还是给出降级工具面，不许默默半死。
  const degrade = isObj(service.degrade) ? service.degrade : null;
  if (!degrade) {
    fail("service.degrade is required", "ABILITY_SERVICE_DEGRADE");
  } else if (!["fail-closed", "degraded"].includes(degrade.mode)) {
    fail(`unknown degrade mode "${degrade.mode}"`, "ABILITY_SERVICE_DEGRADE", "degrade");
  } else if (degrade.mode === "degraded" && !Array.isArray(degrade.degradedTools)) {
    fail("degraded mode must list degradedTools", "ABILITY_SERVICE_DEGRADE", "degrade");
  }

  return { ok: errors.length === 0, errors };
}

/** 身份要求：service 面一律需要设备身份；非 service 面显式 `auth: none` 才可匿名。 */
export function abilityServiceRequiresIdentity(service) {
  if (!isObj(service)) return { required: false, reason: "no-service-face" };
  if (service.auth === "device-identity") return { required: true, reason: "declared" };
  return { required: true, reason: "heavy-service-face" };
}

/** 导出裁决：`none` 全面禁止；`results-only` 允许结果，不允许原始行。 */
export function abilityExportDecision(service, { kind } = {}) {
  const boundary = isObj(service) && isObj(service.dataBoundary) ? service.dataBoundary : {};
  const mode = boundary.exportMode ?? "none";
  if (mode === "none") return { ok: false, code: "ABILITY_EXPORT_FORBIDDEN", mode };
  if (kind === "raw-rows") return { ok: false, code: "ABILITY_EXPORT_FORBIDDEN", mode };
  return { ok: true, mode };
}

/** 失败语义：端点不可达时的行为，与声明一致，不猜。 */
export function abilityServiceDegrade(service) {
  const degrade = isObj(service) && isObj(service.degrade) ? service.degrade : null;
  if (!degrade) return { mode: "fail-closed", degradedTools: [] };
  return { mode: degrade.mode, degradedTools: Array.isArray(degrade.degradedTools) ? [...degrade.degradedTools] : [] };
}

/** 工具名清单（供装配期做「工具全部来自声明」的核对）。 */
export function abilityServiceToolNames(service) {
  if (!isObj(service) || !Array.isArray(service.tools)) return [];
  return service.tools.filter(isObj).map((t) => String(t.name));
}

/** 投影成 ability-endpoints/1 的一行：服务面在会话装配时就是一条 MCP 端点。 */
export function serviceAsAbilityEndpoint(service) {
  if (!isObj(service) || !isObj(service.endpoint)) return null;
  return {
    name: String(service.endpoint.name),
    transport: service.endpoint.transport,
    authRef: service.endpoint.authRef ?? null,
    tools: abilityServiceToolNames(service),
  };
}
