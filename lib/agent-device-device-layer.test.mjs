// Pure tests for the agent-device device layer receipts (no CLI, no network).
import test from "node:test";
import assert from "node:assert/strict";
import {
  RECEIPT_SCHEMA,
  STORY_ID,
  ROUNDTRIP_STEPS,
  parseJsonLoose,
  pngInfo,
  sha256Hex,
  doctorSummary,
  validateDoctor,
  validateRoundtripReceipt,
  validateMissingDeviceReceipt,
  validateCloudProxyHost,
  untestedWindowsHostClaimErrors,
} from "./agent-device-device-layer.js";

function tinyPng(width = 640, height = 360) {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function roundtripReceipt(png = tinyPng()) {
  const steps = ROUNDTRIP_STEPS.map((step) => ({
    step,
    argv: ["agent-device", step, "--json"],
    exit_code: 0,
    ok: true,
    duration_ms: 12,
  }));
  return {
    schema: RECEIPT_SCHEMA,
    story: STORY_ID,
    scenario: "A1",
    captured_at: "2026-12-28T00:00:00.000Z",
    host: { label: "mac", platform: "darwin", arch: "arm64", transport: "local" },
    agent_device: { bin: "agent-device", version: "0.22.17", session: "ad-web-test" },
    request: { platform: "web", target: "https://example.com", device: null, press: "role=link", session: "ad-web-test" },
    doctor: {
      exit_code: 0,
      status: "pass",
      summary: "No blockers found.",
      checks: [
        { id: "agent-device", status: "pass", summary: "ok" },
        { id: "session", status: "info", summary: "No active session." },
      ],
    },
    steps,
    screenshot: {
      file: "receipts/shot.png",
      bytes: png.length,
      sha256: sha256Hex(png),
      png: true,
      width: 640,
      height: 360,
    },
    cleanup: {
      checked_immediately_after_close: true,
      wait_ms: 0,
      session: "ad-web-test",
      sessions_after: [],
      session_listed_after: false,
      disconnect: null,
      connection_connected_after: false,
      residual_lease: false,
    },
    ok: true,
  };
}

function missingDeviceReceipt() {
  return {
    schema: RECEIPT_SCHEMA,
    story: STORY_ID,
    scenario: "A2",
    captured_at: "2026-12-28T00:00:00.000Z",
    host: { label: "mac", platform: "darwin", arch: "arm64", transport: "local" },
    agent_device: { bin: "agent-device", version: "0.22.17", session: "ad-missing-test" },
    request: { platform: "web", target: "https://example.com", device: "No Such Device 12345", session: "ad-missing-test" },
    open: {
      argv: ["agent-device", "open", "https://example.com", "--platform", "web", "--device", "No Such Device 12345", "--json"],
      exit_code: 1,
      duration_ms: 20,
      ok: false,
      error: {
        code: "DEVICE_NOT_FOUND",
        message: "No device named No Such Device 12345",
        details: { dispatched: "no" },
      },
      names_device: true,
      dispatched: "no",
    },
    cleanup: {
      checked_immediately_after_close: true,
      wait_ms: 0,
      session: "ad-missing-test",
      sessions_after: [],
      session_listed_after: false,
      disconnect: null,
      connection_connected_after: false,
      residual_lease: false,
    },
    ok: true,
  };
}

test("parseJsonLoose tolerates a leading log line and stderr noise", () => {
  assert.deepEqual(parseJsonLoose('{"success":true}'), { success: true });
  assert.deepEqual(parseJsonLoose('hint: warming up\n{"success":true,"data":{}}'), { success: true, data: {} });
  assert.equal(parseJsonLoose("not json"), null);
  assert.equal(parseJsonLoose(""), null);
});

test("pngInfo reads IHDR dimensions and rejects non-PNG bytes", () => {
  const info = pngInfo(tinyPng(1280, 577));
  assert.deepEqual(info, { width: 1280, height: 577 });
  assert.equal(pngInfo(Buffer.from("not a png at all")), null);
});

test("doctorSummary + validateDoctor: info checks are allowed, fail checks are not", () => {
  const parsed = {
    success: true,
    data: {
      status: "pass",
      summary: "No blockers found.",
      checks: [
        { id: "device", status: "pass", summary: "1 device available" },
        { id: "session", status: "info", summary: "No active session." },
      ],
    },
  };
  const doc = doctorSummary(parsed, 0);
  assert.deepEqual(validateDoctor(doc), { ok: true, errors: [] });

  const failing = { ...doc, checks: [...doc.checks, { id: "adb", status: "fail", summary: "missing" }] };
  assert.equal(validateDoctor(failing).ok, false);
  assert.equal(validateDoctor({ ...doc, status: "fail" }).ok, false);
  assert.equal(validateDoctor({ ...doc, exit_code: 1 }).ok, false);
  assert.equal(validateDoctor({ ...doc, checks: [] }).ok, false);
});

test("validateRoundtripReceipt accepts a real-shaped receipt and binds PNG bytes", () => {
  const png = tinyPng();
  const receipt = roundtripReceipt(png);
  assert.deepEqual(validateRoundtripReceipt(receipt), { ok: true, errors: [] });
  assert.deepEqual(validateRoundtripReceipt(receipt, { pngBuffer: png }), { ok: true, errors: [] });

  const wrongPng = tinyPng(100, 100);
  const mismatch = validateRoundtripReceipt(receipt, { pngBuffer: wrongPng });
  assert.equal(mismatch.ok, false);
  assert.ok(mismatch.errors.some((e) => e.includes("尺寸")));
  assert.ok(mismatch.errors.some((e) => e.includes("sha256")));
});

test("validateRoundtripReceipt flags missing step, failing step, residual lease and timeout-wait", () => {
  const missing = roundtripReceipt();
  missing.steps = missing.steps.filter((s) => s.step !== "press");
  assert.equal(validateRoundtripReceipt(missing).ok, false);

  const failing = roundtripReceipt();
  failing.steps[0].exit_code = 1;
  failing.steps[0].ok = false;
  assert.equal(validateRoundtripReceipt(failing).ok, false);

  const leaked = roundtripReceipt();
  leaked.cleanup.residual_lease = true;
  leaked.cleanup.sessions_after = ["ad-web-test"];
  leaked.cleanup.session_listed_after = true;
  const leakedResult = validateRoundtripReceipt(leaked);
  assert.equal(leakedResult.ok, false);
  assert.ok(leakedResult.errors.some((e) => e.includes("residual_lease")));

  const waited = roundtripReceipt();
  waited.cleanup.checked_immediately_after_close = false;
  assert.equal(validateRoundtripReceipt(waited).ok, false);

  const notPng = roundtripReceipt();
  notPng.screenshot.png = false;
  assert.equal(validateRoundtripReceipt(notPng).ok, false);
});

test("validateMissingDeviceReceipt requires named error, failure exit, and no dispatch", () => {
  const receipt = missingDeviceReceipt();
  assert.deepEqual(validateMissingDeviceReceipt(receipt), { ok: true, errors: [] });

  const silent = missingDeviceReceipt();
  silent.open.exit_code = 0;
  silent.open.ok = true;
  assert.equal(validateMissingDeviceReceipt(silent).ok, false);

  const unnamed = missingDeviceReceipt();
  unnamed.open.error.message = "No device found";
  unnamed.open.names_device = false;
  const unnamedResult = validateMissingDeviceReceipt(unnamed);
  assert.equal(unnamedResult.ok, false);
  assert.ok(unnamedResult.errors.some((e) => e.includes("点名设备")));

  const fellThrough = missingDeviceReceipt();
  fellThrough.open.dispatched = "yes";
  assert.equal(validateMissingDeviceReceipt(fellThrough).ok, false);

  const wrongCode = missingDeviceReceipt();
  wrongCode.open.error.code = "INTERNAL";
  assert.equal(validateMissingDeviceReceipt(wrongCode).ok, false);

  const committedSession = missingDeviceReceipt();
  committedSession.cleanup.residual_lease = true;
  assert.equal(validateMissingDeviceReceipt(committedSession).ok, false);
});

test("validateCloudProxyHost requires proxy+ssh-L, a fleet cloud host, loopback URL and android", () => {
  const receipt = roundtripReceipt();
  receipt.scenario = "A3";
  receipt.host = {
    label: "macos-client via ssh -L -> cheap4",
    platform: "darwin",
    arch: "arm64",
    transport: "proxy+ssh-L",
    daemon_host: "cheap4-cloud-linux-kvm (100.64.0.8) Android 11 emulator adtest",
    tunnel: "ssh -N -L 14310:127.0.0.1:4310 root@100.64.0.8",
    proxy_base_url: "http://127.0.0.1:14310/agent-device",
  };
  receipt.request.platform = "android";
  assert.deepEqual(validateCloudProxyHost(receipt), { ok: true, errors: [] });

  const local = { ...receipt, host: { ...receipt.host, transport: "local" } };
  assert.equal(validateCloudProxyHost(local).ok, false);

  const noTunnel = { ...receipt, host: { ...receipt.host, tunnel: "ssh root@cheap4" } };
  assert.equal(validateCloudProxyHost(noTunnel).ok, false);

  const noCloudHost = { ...receipt, host: { ...receipt.host, daemon_host: "chengs-mac local" } };
  const noCloudResult = validateCloudProxyHost(noCloudHost);
  assert.equal(noCloudResult.ok, false);
  assert.ok(noCloudResult.errors.some((e) => e.includes("云端设备主机")));

  const nonLoopback = { ...receipt, host: { ...receipt.host, proxy_base_url: "http://10.0.0.8:4310/agent-device" } };
  assert.equal(validateCloudProxyHost(nonLoopback).ok, false);

  const web = { ...receipt, request: { ...receipt.request, platform: "web" } };
  assert.equal(validateCloudProxyHost(web).ok, false);
});

test("untestedWindowsHostClaimErrors rejects a Windows host claim in the claim surface", () => {
  assert.deepEqual(untestedWindowsHostClaimErrors("runs-on: macos-latest\n--platform ios"), []);
  assert.equal(untestedWindowsHostClaimErrors("supports Windows native host").length, 1);
});