import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./apps/web/src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: [
      "apps/*/tests/**/*.test.{ts,tsx}",
      "services/*/tests/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
  },
});
