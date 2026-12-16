import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./browser-tests",
  timeout: 120_000,
  expect: { timeout: 10_000 },
  workers: 1,
  use: {
    baseURL: process.env.ELEPHANT_BROWSER_URL ?? "http://127.0.0.1:5173",
    browserName: "chromium",
    channel: process.env.ELEPHANT_BROWSER === "bundled" ? undefined : process.env.ELEPHANT_BROWSER ?? "chrome",
    screenshot: "only-on-failure",
  },
});
