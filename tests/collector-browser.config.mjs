import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "collector-browser.spec.mjs",
  fullyParallel: false,
  retries: 0,
  workers: 1,
  timeout: 120000,
  expect: { timeout: 15000 },
  reporter: "list",
  outputDir: process.env.COLLECTOR_TEST_OUTPUT,
  use: { browserName: "chromium", headless: true, timezoneId: "Asia/Shanghai", locale: "en-GB", viewport: { width: 1280, height: 900 } }
});
