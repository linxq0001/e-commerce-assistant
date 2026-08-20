import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/main.ts", "src/migrate.ts", "src/worker.ts"],
  format: ["esm"],
  platform: "node",
  target: "node24",
  bundle: true,
  noExternal: ["@commerce/service-runtime"],
  clean: true,
  sourcemap: true,
});
