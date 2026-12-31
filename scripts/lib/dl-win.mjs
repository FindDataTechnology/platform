// Windows download-host transport for release-sync / mobile-release-sync.
//
// The public download root moved off the cheap k3s node (/srv/dl) to the
// Windows laptop (D:/fd-installers/dl) in 2026-12-28.  Windows OpenSSH drops
// the first handshake fairly often, so every ssh/scp call here retries; remote
// commands are sent as PowerShell -EncodedCommand so paths with spaces and the
// default cmd.exe shell never need shell quoting.
import { spawnSync } from "node:child_process";
import path from "node:path";

export function isWindowsDlRoot(root) {
  return /^[A-Za-z]:[\\/]/.test(String(root || "")) || String(root || "").startsWith("\\\\");
}

function winPath(p) {
  return String(p).replace(/\//g, "\\");
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function sleepSync(sec) {
  spawnSync("sleep", [String(sec)]);
}

function psScript(lines) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    ...lines,
  ].join("\n");
}

function sshPs(host, lines, { tries = 6 } = {}) {
  const encoded = Buffer.from(psScript(lines), "utf16le").toString("base64");
  let last = "";
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    const res = spawnSync(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", host, "powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      { encoding: "utf8" },
    );
    if (res.status === 0) return res.stdout || "";
    last = (res.stderr || res.stdout || "").trim();
    if (attempt < tries) sleepSync(1);
  }
  throw new Error(`ssh ${host} powershell failed after ${tries} tries: ${last}`);
}

export function winMkdir(host, dir) {
  sshPs(host, [`New-Item -ItemType Directory -Force -Path ${psQuote(winPath(dir))} | Out-Null`]);
}

export function winUpload(host, files, destDir) {
  if (!files.length) return;
  winMkdir(host, destDir);
  const target = `${host}:${winPath(destDir).replace(/\\/g, "/").replace(/\/+$/, "")}/`;
  let last = "";
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const res = spawnSync(
      "scp",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ...files, target],
      { encoding: "utf8" },
    );
    if (res.status === 0) return;
    last = (res.stderr || res.stdout || "").trim();
    sleepSync(2);
  }
  throw new Error(`scp to ${target} failed after 8 tries: ${last}`);
}

export function winHardlink(host, pairs) {
  if (!pairs.length) return;
  const lines = ["$n = 0"];
  for (const { src, dst } of pairs) {
    const d = winPath(dst);
    const s = winPath(src);
    lines.push(`$d = ${psQuote(d)}`);
    lines.push(`$dir = Split-Path -Parent $d`);
    lines.push("if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }");
    lines.push(`if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Force }`);
    lines.push(`New-Item -ItemType HardLink -Path $d -Target ${psQuote(s)} -Force | Out-Null`);
    lines.push("$n++");
  }
  lines.push("Write-Output \"hardlinks_created=$n\"");
  sshPs(host, lines);
}

export function winListDir(host, dir, { dirsOnly = false } = {}) {
  const out = sshPs(host, [
    `$d = ${psQuote(winPath(dir))}`,
    "if (-not (Test-Path -LiteralPath $d)) { exit 0 }",
    `Get-ChildItem -LiteralPath $d -Force ${dirsOnly ? "-Directory " : ""}| ForEach-Object { Write-Output $_.Name }`,
  ]);
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

export function winReadFile(host, file) {
  return sshPs(host, [
    `$f = ${psQuote(winPath(file))}`,
    "if (Test-Path -LiteralPath $f) { Get-Content -Raw -Encoding UTF8 -LiteralPath $f }",
  ]);
}

export function winRemoveDirs(host, dirs) {
  if (!dirs.length) return;
  sshPs(host, [
    ...dirs.map((d) => `Remove-Item -LiteralPath ${psQuote(winPath(d))} -Recurse -Force`),
  ]);
}

// Same TAB-separated shape release-sync.parseDlListing already consumes:
//   <name>\t<size>\t<base64 sha512>
export function winVersionListing(host, dir) {
  return sshPs(host, [
    `$d = ${psQuote(winPath(dir))}`,
    "Get-ChildItem -LiteralPath $d -Force -File | ForEach-Object {",
    "  $h = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA512).Hash",
    "  $bytes = New-Object byte[] ($h.Length / 2)",
    "  for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($h.Substring($i * 2, 2), 16) }",
    "  $b64 = [Convert]::ToBase64String($bytes)",
    "  Write-Output ($_.Name + [char]9 + $_.Length + [char]9 + $b64)",
    "}",
  ]);
}

export function winBasename(file) {
  return path.basename(file);
}