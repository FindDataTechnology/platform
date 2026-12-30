// ── agent-device device layer (story us-mcd-agent-device-layer) ─────────────
//
// agent-device（Callstack，MIT）提供 CLI/MCP 的设备会话原语：open → snapshot →
// press → screenshot → close，设备主机上 `agent-device proxy` 暴露 daemon，
// 其它机器经隧道（cloudflared / ssh -L）连接。这个模块只放纯函数：把 CLI 的
// JSON 输出归类成回执（agent-device-device-layer-receipt/1），并校验回执是否
// 真的满足验收场景。采集回执的可执行入口是 scripts/agent-device-device-layer.mjs。

import crypto from "node:crypto";

export const STORY_ID = "us-mcd-agent-device-layer";
export const RECEIPT_SCHEMA = "agent-device-device-layer-receipt/1";
export const ROUNDTRIP_STEPS = Object.freeze(["open", "snapshot", "press", "screenshot", "close"]);
export const REQUIRED_MISSING_DEVICE_CODE = "DEVICE_NOT_FOUND";

// agent-device 偶尔在 JSON 前打印一行提示（或把 JSON 打到 stderr）。
export function parseJsonLoose(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {}
  for (const marker of ["{", "["]) {
    const at = trimmed.indexOf(marker);
    if (at < 0) continue;
    try {
      return JSON.parse(trimmed.slice(at));
    } catch {}
  }
  return null;
}

// 只认 PNG：8 字节签名 + IHDR 里的 width/height（big-endian）。
export function pngInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < signature.length; i++) {
    if (buf[i] !== signature[i]) return null;
  }
  if (buf.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

export function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function doctorSummary(parsed, exitCode) {
  const data = parsed?.data ?? null;
  const checks = Array.isArray(data?.checks)
    ? data.checks.map((c) => ({ id: String(c?.id ?? ""), status: String(c?.status ?? ""), summary: String(c?.summary ?? "") }))
    : [];
  return {
    exit_code: Number.isInteger(exitCode) ? exitCode : -1,
    status: String(data?.status ?? (parsed?.success === true ? "pass" : "fail")),
    summary: String(data?.summary ?? parsed?.error?.message ?? ""),
    checks,
  };
}

// doctor 全绿 = 退出码 0、总状态 pass、没有任何非 pass/info 的检查项。
export function validateDoctor(doc) {
  const errors = [];
  if (!doc || typeof doc !== "object") return { ok: false, errors: ["doctor 缺失"] };
  if (doc.exit_code !== 0) errors.push(`doctor 退出码 ${doc.exit_code} ≠ 0`);
  if (doc.status !== "pass") errors.push(`doctor 状态 ${JSON.stringify(doc.status)} ≠ pass`);
  const checks = Array.isArray(doc.checks) ? doc.checks : [];
  if (checks.length === 0) errors.push("doctor 没有 checks[] 明细");
  for (const c of checks) {
    if (!["pass", "info"].includes(c?.status)) errors.push(`doctor check ${c?.id} status=${c?.status}`);
  }
  return { ok: errors.length === 0, errors };
}

function stepByName(receipt, name) {
  return (Array.isArray(receipt?.steps) ? receipt.steps : []).find((s) => s?.step === name) ?? null;
}

// A1 / A3 共用的往返校验：doctor 全绿 + 五步全绿 + PNG 真实 + close 后无残留。
export function validateRoundtripReceipt(receipt, opts = {}) {
  const errors = [];
  if (!receipt || typeof receipt !== "object") return { ok: false, errors: ["回执不是对象"] };
  if (receipt.schema !== RECEIPT_SCHEMA) errors.push(`schema ${JSON.stringify(receipt.schema)} ≠ ${RECEIPT_SCHEMA}`);
  if (receipt.story !== STORY_ID) errors.push(`story ${JSON.stringify(receipt.story)} ≠ ${STORY_ID}`);
  if (receipt.ok !== true) errors.push("回执 ok !== true");
  errors.push(...validateDoctor(receipt.doctor).errors);

  for (const name of ROUNDTRIP_STEPS) {
    const step = stepByName(receipt, name);
    if (!step) {
      errors.push(`缺少步骤 ${name}`);
      continue;
    }
    if (step.exit_code !== 0) errors.push(`步骤 ${name} 退出码 ${step.exit_code} ≠ 0`);
    if (step.ok !== true) errors.push(`步骤 ${name} ok !== true`);
    if (!Array.isArray(step.argv) || step.argv.length === 0) errors.push(`步骤 ${name} 缺 argv（不可复现）`);
  }

  const shot = receipt.screenshot;
  if (!shot || typeof shot !== "object") {
    errors.push("缺少 screenshot 元数据");
  } else {
    if (shot.png !== true) errors.push("screenshot.png !== true");
    if (!(shot.bytes > 0)) errors.push(`screenshot.bytes ${shot.bytes} 非正`);
    if (!(shot.width > 0) || !(shot.height > 0)) errors.push("screenshot 宽高缺失");
    if (!/^[0-9a-f]{64}$/.test(String(shot.sha256 ?? ""))) errors.push("screenshot.sha256 形态不对");
    if (typeof shot.file !== "string" || !shot.file.trim()) errors.push("screenshot.file 缺失");
    if (Buffer.isBuffer(opts.pngBuffer)) {
      const info = pngInfo(opts.pngBuffer);
      if (!info) {
        errors.push("PNG 文件签名/IHDR 无效");
      } else {
        if (info.width !== shot.width || info.height !== shot.height) {
          errors.push(`PNG 尺寸 ${info.width}x${info.height} ≠ 回执 ${shot.width}x${shot.height}`);
        }
      }
      if (sha256Hex(opts.pngBuffer) !== shot.sha256) errors.push("PNG sha256 与回执不一致");
      if (opts.pngBuffer.length !== shot.bytes) errors.push(`PNG bytes ${opts.pngBuffer.length} ≠ 回执 ${shot.bytes}`);
    }
  }

  const cleanup = receipt.cleanup;
  if (!cleanup || typeof cleanup !== "object") {
    errors.push("缺少 cleanup 元数据");
  } else {
    if (cleanup.residual_lease !== false) errors.push(`cleanup.residual_lease ${JSON.stringify(cleanup.residual_lease)} ≠ false`);
    if (cleanup.session_listed_after !== false) errors.push("close 后 session 仍在列表里");
    if (!Array.isArray(cleanup.sessions_after)) {
      errors.push("cleanup.sessions_after 不是数组");
    } else if (cleanup.session && cleanup.sessions_after.includes(cleanup.session)) {
      errors.push(`close 后仍有同名 session ${cleanup.session}`);
    }
    if (cleanup.checked_immediately_after_close !== true) errors.push("没有记录 close 后立即检查（非等会话超时）");
  }
  return { ok: errors.length === 0, errors };
}

// A2：不存在的设备名必须是明确失败，点名设备，且没有派发到别的设备。
export function validateMissingDeviceReceipt(receipt) {
  const errors = [];
  if (!receipt || typeof receipt !== "object") return { ok: false, errors: ["回执不是对象"] };
  if (receipt.schema !== RECEIPT_SCHEMA) errors.push(`schema ${JSON.stringify(receipt.schema)} ≠ ${RECEIPT_SCHEMA}`);
  if (receipt.story !== STORY_ID) errors.push(`story ${JSON.stringify(receipt.story)} ≠ ${STORY_ID}`);
  if (receipt.scenario !== "A2") errors.push(`scenario ${JSON.stringify(receipt.scenario)} ≠ A2`);
  if (receipt.ok !== true) errors.push("回执 ok !== true");

  const device = receipt.request?.device;
  if (typeof device !== "string" || !device.trim()) errors.push("缺少 request.device（不存在设备名）");
  const open = receipt.open;
  if (!open || typeof open !== "object") {
    errors.push("缺少 open 记录");
  } else {
    if (open.exit_code === 0) errors.push("open 对不存在设备返回 0（静默成功）");
    if (open.ok !== false) errors.push("open.ok 应为 false");
    const error = open.error;
    if (!error || typeof error !== "object") {
      errors.push("open 没有结构化 error");
    } else {
      if (error.code !== REQUIRED_MISSING_DEVICE_CODE) {
        errors.push(`error.code ${JSON.stringify(error.code)} ≠ ${REQUIRED_MISSING_DEVICE_CODE}`);
      }
      if (typeof error.message !== "string" || !error.message.includes(String(device ?? ""))) {
        errors.push("error.message 没有点名设备");
      }
    }
    if (open.names_device !== true) errors.push("open.names_device !== true");
    const dispatched = String(open.dispatched ?? "");
    if (!dispatched || dispatched === "yes") {
      errors.push(`open.dispatched ${JSON.stringify(open.dispatched)} 说明可能落到别的设备执行`);
    }
  }

  const cleanup = receipt.cleanup;
  if (!cleanup || typeof cleanup !== "object") {
    errors.push("缺少 cleanup 元数据");
  } else {
    if (cleanup.residual_lease !== false) errors.push("失败后残留 lease");
    if (cleanup.session_listed_after !== false) errors.push("失败后 session 仍在列表里");
    if (cleanup.checked_immediately_after_close !== true) errors.push("没有记录失败后立即检查 session 列表");
  }
  return { ok: errors.length === 0, errors };
}

// A3：云端设备主机回执的主机侧判据——设备主机在云端 fleet 节点（cheapN）上
// 跑 `agent-device proxy`，客户端经 `ssh -L` 回环隧道连它，目标是 Android 模拟器。
export function validateCloudProxyHost(receipt) {
  const errors = [];
  if (!receipt || typeof receipt !== "object") return { ok: false, errors: ["回执不是对象"] };
  const host = receipt.host ?? {};
  if (host.transport !== "proxy+ssh-L") {
    errors.push(`host.transport ${JSON.stringify(host.transport)} ≠ proxy+ssh-L`);
  }
  if (!/ssh\b.*-L/.test(String(host.tunnel ?? ""))) {
    errors.push("host.tunnel 未记录 ssh -L 隧道命令");
  }
  if (!/\bcheap\d+\b/.test(String(host.daemon_host ?? ""))) {
    errors.push("host.daemon_host 未点名云端设备主机（fleet cheapN）");
  }
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(String(host.proxy_base_url ?? ""))) {
    errors.push("host.proxy_base_url 不是经隧道的本地回环地址");
  }
  if (receipt.request?.platform !== "android") {
    errors.push(`request.platform ${JSON.stringify(receipt.request?.platform)} ≠ android`);
  }
  return { ok: errors.length === 0, errors };
}

// 宣称为设备云主机做的接线（workflow）不能出现未实测的 Windows 原生 host 宣称。
export function untestedWindowsHostClaimErrors(text) {
  const errors = [];
  if (typeof text !== "string" || !text.trim()) return errors;
  if (/windows/i.test(text)) {
    errors.push("宣称面出现 Windows host 字样：未实测 Windows 原生 host 前不得写进宣称面");
  }
  return errors;
}