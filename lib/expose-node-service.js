// expose-node-service — 把 `facet expose node` 装成常驻用户服务（macOS LaunchAgent /
// Linux systemd --user），解决「初次布置 + 崩溃自拉起」；纯构建函数与注入式 exec 便于单测。
//
// 节点密钥只落一份：<FACET_HOME>/expose/node.json（0600）。plist / unit 只带
// `--config <node.json>`，不含明文令牌。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

export const NODE_SERVICE_SCHEMA = "facet-expose-node-service/1";
const DARWIN_LABEL = "com.finddata.facet-expose-node";
const LINUX_UNIT = "facet-expose-node";

export function defaultNodeServiceLabel(platform = process.platform) {
  return platform === "darwin" ? DARWIN_LABEL : LINUX_UNIT;
}

export function xmlEscape(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function resolveNodeServicePaths({ platform = process.platform, home = os.homedir(), label } = {}) {
  const lab = label || defaultNodeServiceLabel(platform);
  const configDir = path.join(home, ".facet", "expose");
  const base = {
    label: lab,
    platform,
    configDir,
    configPath: path.join(configDir, "node.json"),
    logPath: path.join(configDir, "node.log"),
    serviceFile: null,
    supported: false,
  };
  if (platform === "darwin") {
    return { ...base, supported: true, serviceFile: path.join(home, "Library", "LaunchAgents", `${lab}.plist`) };
  }
  if (platform === "linux") {
    return { ...base, supported: true, serviceFile: path.join(home, ".config", "systemd", "user", `${lab}.service`) };
  }
  return base;
}

/** LaunchAgent plist：RunAtLoad + KeepAlive，日志进 ~/.facet/expose/node.log。 */
export function buildLaunchAgentPlist({ label, nodePath, facetEntry, configPath, logPath }) {
  const args = [nodePath, facetEntry, "expose", "node", "--config", configPath];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${xmlEscape(label)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...args.map((a) => `    <string>${xmlEscape(a)}</string>`),
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>StandardOutPath</key>",
    `  <string>${xmlEscape(logPath)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${xmlEscape(logPath)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/** systemd --user unit：Restart=always；令牌由 `--config` 指向的 0600 文件提供。 */
export function buildSystemdUnit({ label, nodePath, facetEntry, configPath, machineId }) {
  const q = (s) => (/[\s"'\\]/.test(String(s)) ? `"${String(s).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"` : String(s));
  return [
    "[Unit]",
    `Description=Facet expose node agent (${String(machineId ?? "").replace(/[\r\n]/g, " ")})`,
    "After=network-online.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    `ExecStart=${q(nodePath)} ${q(facetEntry)} expose node --config ${q(configPath)}`,
    "Restart=always",
    "RestartSec=5",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

export function validateNodeServiceFields({ machineId, nodeToken, edgeUrl } = {}) {
  if (!machineId || !/^m_[0-9a-f]+$/i.test(String(machineId).trim())) {
    return { ok: false, error: "缺少或非法的 machineId（应为 machine add 返回的 m_…）" };
  }
  if (!nodeToken || !/^exn_[A-Za-z0-9_-]+$/.test(String(nodeToken).trim())) {
    return { ok: false, error: "缺少或非法的 nodeToken（应为 machine add 返回的一次性 exn_… 密钥）" };
  }
  let u;
  try {
    u = new URL(String(edgeUrl ?? "").trim());
  } catch {
    return { ok: false, error: "缺少或非法的 hub 地址（--hub <FACET 地址>）" };
  }
  if (!["http:", "https:", "ws:", "wss:"].includes(u.protocol)) {
    return { ok: false, error: `hub 地址协议不支持: ${u.protocol}` };
  }
  return { ok: true };
}

export function writeNodeConfig(configPath, { machineId, nodeToken, edgeUrl, label, now = Date.now() } = {}) {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const data = {
    schema: NODE_SERVICE_SCHEMA,
    machineId: String(machineId).trim(),
    nodeToken: String(nodeToken).trim(),
    edgeUrl: String(edgeUrl).trim(),
    label: label ?? null,
    installedAt: new Date(now).toISOString(),
  };
  const tmp = `${configPath}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, configPath);
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    /* best-effort on filesystems without chmod */
  }
  return data;
}

export function readNodeConfig(configPath) {
  let raw;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch {
    return null;
  }
  try {
    const j = JSON.parse(raw);
    if (!j || typeof j !== "object") return null;
    return {
      machineId: j.machineId ?? null,
      nodeToken: j.nodeToken ?? null,
      edgeUrl: j.edgeUrl ?? j.hub ?? null,
      label: j.label ?? null,
      installedAt: j.installedAt ?? null,
      // 多边缘：edges[] 每项一套 { edgeUrl, machineId?, nodeToken? }（可省略则回落到顶层凭据）
      edges: Array.isArray(j.edges)
        ? j.edges
            .filter((e) => e && typeof e === "object")
            .map((e) => ({ edgeUrl: e.edgeUrl ?? e.hub ?? null, machineId: e.machineId ?? null, nodeToken: e.nodeToken ?? null }))
        : null,
    };
  } catch {
    return null;
  }
}

function runExec(exec, cmd, args) {
  try {
    const r = exec(cmd, args);
    return { status: r?.status ?? (r?.error ? 1 : 0), stdout: r?.stdout ?? "", stderr: r?.stderr ?? "" };
  } catch (e) {
    return { status: 1, stdout: "", stderr: String(e?.message ?? e) };
  }
}

const defaultExec = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8" });

/** 计算要写的文件与命令（纯函数，dry-run 与单测用）。 */
export function planNodeService({
  platform = process.platform,
  home = os.homedir(),
  label,
  nodePath = process.execPath,
  facetEntry,
  machineId,
  nodeToken,
  edgeUrl,
} = {}) {
  const paths = resolveNodeServicePaths({ platform, home, label });
  if (!paths.supported) {
    return { ok: false, error: `当前平台 ${platform} 暂不支持自动安装常驻服务（支持 darwin / linux）；可前台运行 facet expose node` };
  }
  if (!facetEntry) return { ok: false, error: "缺少 facet CLI 入口路径" };
  const v = validateNodeServiceFields({ machineId, nodeToken, edgeUrl });
  if (!v.ok) return v;
  const config = {
    schema: NODE_SERVICE_SCHEMA,
    machineId: String(machineId).trim(),
    nodeToken: String(nodeToken).trim(),
    edgeUrl: String(edgeUrl).trim(),
    label: paths.label,
  };
  const content =
    platform === "darwin"
      ? buildLaunchAgentPlist({ label: paths.label, nodePath, facetEntry, configPath: paths.configPath, logPath: paths.logPath })
      : buildSystemdUnit({ label: paths.label, nodePath, facetEntry, configPath: paths.configPath, machineId: config.machineId });
  return {
    ok: true,
    ...paths,
    config,
    files: [
      { path: paths.configPath, content: `${JSON.stringify(config, null, 2)}\n`, mode: 0o600 },
      { path: paths.serviceFile, content, mode: 0o600 },
    ],
  };
}

export function installNodeService(options = {}) {
  const plan = planNodeService(options);
  if (!plan.ok) return plan;
  if (options.dryRun) return { ok: true, dryRun: true, ...plan };
  const exec = options.exec || defaultExec;
  for (const f of plan.files) {
    fs.mkdirSync(path.dirname(f.path), { recursive: true, mode: 0o700 });
    const tmp = `${f.path}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
    fs.writeFileSync(tmp, f.content, { mode: f.mode });
    fs.renameSync(tmp, f.path);
    try {
      fs.chmodSync(f.path, f.mode);
    } catch {
      /* best-effort */
    }
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const steps = [];
  let failed = null;
  if (plan.platform === "darwin") {
    const domain = `gui/${uid}`;
    const bootout = runExec(exec, "launchctl", ["bootout", `${domain}/${plan.label}`]);
    steps.push({ cmd: "launchctl bootout", status: bootout.status, stderr: bootout.stderr.trim() });
    const bootstrap = runExec(exec, "launchctl", ["bootstrap", domain, plan.serviceFile]);
    steps.push({ cmd: "launchctl bootstrap", status: bootstrap.status, stderr: bootstrap.stderr.trim() });
    if (bootstrap.status !== 0) failed = bootstrap.stderr.trim() || `launchctl bootstrap exit ${bootstrap.status}`;
  } else if (plan.platform === "linux") {
    const reload = runExec(exec, "systemctl", ["--user", "daemon-reload"]);
    steps.push({ cmd: "systemctl --user daemon-reload", status: reload.status, stderr: reload.stderr.trim() });
    const enable = runExec(exec, "systemctl", ["--user", "enable", "--now", `${plan.label}.service`]);
    steps.push({ cmd: "systemctl --user enable --now", status: enable.status, stderr: enable.stderr.trim() });
    if (enable.status !== 0) failed = enable.stderr.trim() || `systemctl enable exit ${enable.status}`;
  }
  return {
    ok: !failed,
    ...(failed ? { error: failed } : {}),
    platform: plan.platform,
    label: plan.label,
    configPath: plan.configPath,
    serviceFile: plan.serviceFile,
    logPath: plan.logPath,
    machineId: plan.config.machineId,
    edgeUrl: plan.config.edgeUrl,
    steps,
  };
}

export function statusNodeService(options = {}) {
  const paths = resolveNodeServicePaths(options);
  const exec = options.exec || defaultExec;
  const config = readNodeConfig(paths.configPath);
  const installed = Boolean(paths.serviceFile && fs.existsSync(paths.serviceFile));
  let active = false;
  let detail = "";
  if (paths.supported && installed) {
    if (paths.platform === "darwin") {
      const uid = typeof process.getuid === "function" ? process.getuid() : 0;
      const r = runExec(exec, "launchctl", ["print", `gui/${uid}/${paths.label}`]);
      active = r.status === 0;
      if (!active) detail = r.stderr.trim();
    } else if (paths.platform === "linux") {
      const r = runExec(exec, "systemctl", ["--user", "is-active", `${paths.label}.service`]);
      active = r.status === 0 && /^active\b/.test(r.stdout.trim());
      detail = r.stdout.trim() || r.stderr.trim();
    }
  }
  return {
    ok: true,
    supported: paths.supported,
    platform: paths.platform,
    label: paths.label,
    installed,
    active,
    detail,
    configPath: paths.configPath,
    serviceFile: paths.serviceFile,
    logPath: paths.logPath,
    config,
    hasToken: Boolean(config?.nodeToken),
  };
}

export function uninstallNodeService(options = {}) {
  const paths = resolveNodeServicePaths(options);
  if (!paths.supported) return { ok: false, error: `当前平台 ${paths.platform} 暂不支持自动卸载常驻服务` };
  const exec = options.exec || defaultExec;
  const steps = [];
  if (paths.platform === "darwin") {
    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    const bootout = runExec(exec, "launchctl", ["bootout", `gui/${uid}/${paths.label}`]);
    steps.push({ cmd: "launchctl bootout", status: bootout.status, stderr: bootout.stderr.trim() });
  } else if (paths.platform === "linux") {
    const disable = runExec(exec, "systemctl", ["--user", "disable", "--now", `${paths.label}.service`]);
    steps.push({ cmd: "systemctl --user disable --now", status: disable.status, stderr: disable.stderr.trim() });
  }
  let removedService = false;
  try {
    fs.rmSync(paths.serviceFile, { force: true });
    removedService = true;
  } catch {
    /* ignore */
  }
  if (paths.platform === "linux") runExec(exec, "systemctl", ["--user", "daemon-reload"]);
  let removedConfig = false;
  if (options.purge) {
    try {
      fs.rmSync(paths.configPath, { force: true });
      removedConfig = true;
    } catch {
      /* ignore */
    }
  }
  return {
    ok: true,
    platform: paths.platform,
    label: paths.label,
    serviceFile: paths.serviceFile,
    removedService,
    removedConfig,
    configPath: paths.configPath,
    steps,
  };
}
