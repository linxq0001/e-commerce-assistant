import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./apps/web/src", import.meta.url)),
      "server-only": fileURLToPath(
        new URL("./tests/support/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    globalSetup: ["./tests/support/postgres-test-setup.ts"],
    maxWorkers: 4,
    include: [
      "apps/*/tests/**/*.test.{ts,tsx}",
      "packages/*/tests/**/*.test.ts",
      "services/*/tests/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
  },
});
