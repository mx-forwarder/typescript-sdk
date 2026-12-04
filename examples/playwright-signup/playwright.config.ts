import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  // Email round trips take seconds: leave room for a 60 s wait.
  timeout: 90_000,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: process.env.APP_URL ?? "http://localhost:3000" },
});
