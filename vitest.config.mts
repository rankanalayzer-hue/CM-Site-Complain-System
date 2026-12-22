import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { testDatabaseUrl } from "./tests/db-url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    environment: "node",
    globalSetup: ["./tests/global-setup.ts"],
    env: { DATABASE_URL: testDatabaseUrl(), SEED_DEV_PASSWORD: "test-password" },
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
