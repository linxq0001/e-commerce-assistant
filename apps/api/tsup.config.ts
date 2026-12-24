import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/db/migrate.ts"],
  format: ["esm"],
  platform: "node",
  target: "node24",
  bundle: true,
  external: ["pg", "sharp"],
  noExternal: ["@commerce/contracts"],
  removeNodeProtocol: false,
  clean: true,
  sourcemap: true,
});
