#!/usr/bin/env node
// CLI：给件目录/标签文件签名或验签（D4）
// node scripts/ability-label-sign.mjs --sign <label.json> --key <private.pem> [--out <file>]
// node scripts/ability-label-sign.mjs --verify <label.json> --pub <public.pem>
import fs from "node:fs";
import { signLabel, verifyLabel } from "../lib/ability-label.js";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const asJson = args.includes("--json");

const signTarget = flag("--sign");
const verifyTarget = flag("--verify");

function fail(code, detail) {
  const payload = { ok: false, code, ...(detail ? { detail } : {}) };
  if (asJson) console.log(JSON.stringify(payload));
  else console.error(`${code}${detail ? `: ${detail}` : ""}`);
  process.exit(1);
}

if (signTarget) {
  const keyPath = flag("--key");
  if (!keyPath) fail("USAGE", "--key <private.pem> 必填");
  const label = JSON.parse(fs.readFileSync(signTarget, "utf8"));
  const signed = signLabel(label, fs.readFileSync(keyPath, "utf8"));
  const out = flag("--out");
  if (out) fs.writeFileSync(out, `${JSON.stringify(signed, null, 2)}\n`);
  if (asJson) console.log(JSON.stringify({ ok: true, signer: signed.signer, out: out ?? null }));
  else console.log(`signed ${signed.ability ?? signTarget} by ${signed.signer}`);
  process.exit(0);
}

if (verifyTarget) {
  const pubPath = flag("--pub");
  if (!pubPath) fail("USAGE", "--pub <public.pem> 必填");
  const label = JSON.parse(fs.readFileSync(verifyTarget, "utf8"));
  const result = verifyLabel(label, fs.readFileSync(pubPath, "utf8"));
  if (asJson) console.log(JSON.stringify(result));
  else if (result.ok) console.log(`verified ${label.ability ?? verifyTarget} by ${result.signer}`);
  if (!result.ok) process.exit(1);
  process.exit(0);
}

console.error("usage: --sign <label.json> --key <private.pem> | --verify <label.json> --pub <public.pem>");
process.exit(2);
