import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests",
  timeout: 50000,
  use: {
    viewport: { width: 1440, height: 900 },
    launchOptions: { executablePath: process.env.CHROME_PATH },
  },
});
