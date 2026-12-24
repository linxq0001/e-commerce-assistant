import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  platform: "node",
  target: "node24",
  bundle: true,
  external: ["playwright-core", "cloakbrowser", "sharp"],
  noExternal: ["@commerce/contracts"],
  removeNodeProtocol: false,
  clean: true,
  sourcemap: true,
});
