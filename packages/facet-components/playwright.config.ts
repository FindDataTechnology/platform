import { defineConfig } from "@playwright/test";

/**
 * 视觉门配置：本地用系统 Chrome（channel: chrome），CI 可用 PW_CHANNEL 覆盖。
 * 等宽视口 + 固定浅色/时区/语言，基线图写入 test/visual/baseline/。
 */
export default defineConfig({
  testDir: "./test/visual",
  testMatch: "visual.spec.ts",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  snapshotPathTemplate: "{testDir}/baseline/{arg}{ext}",
  expect: {
    toHaveScreenshot: {
      animations: "disabled",
      caret: "hide",
      maxDiffPixelRatio: 0.002,
    },
  },
  use: {
    baseURL: "http://127.0.0.1:4173",
    viewport: { width: 960, height: 640 },
    deviceScaleFactor: 1,
    channel: process.env.PW_CHANNEL || "chrome",
    colorScheme: "light",
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    launchOptions: { args: ["--font-render-hinting=none"] },
  },
  webServer: {
    command: "npm run dev:visual",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});