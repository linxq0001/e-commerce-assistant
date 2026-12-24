import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/main.ts", "src/migrate.ts", "src/migrate-from-publishing.ts", "src/worker.ts"],
  format: ["esm"],
  platform: "node",
  target: "node24",
  bundle: true,
  external: ["pg"],
  noExternal: ["@commerce/service-runtime"],
  removeNodeProtocol: false,
  clean: true,
  sourcemap: true,
});
