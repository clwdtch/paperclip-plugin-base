import esbuild from "esbuild";
import { createPluginBundlerPresets } from "@paperclipai/plugin-sdk/bundlers";

const presets = createPluginBundlerPresets({ uiEntry: "src/ui/index.tsx" });

// Emit the pure-logic module separately (dist/base-core.js) so the unit tests can
// import its dependency-free helpers directly. The worker bundle still inlines
// its own copy via the normal bundle graph.
const core = {
  entryPoints: ["src/base-core.ts"],
  outdir: "dist",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  sourcemap: true,
  external: ["@paperclipai/plugin-sdk"],
};

await Promise.all([
  esbuild.build(presets.esbuild.worker),
  esbuild.build(presets.esbuild.manifest),
  esbuild.build(presets.esbuild.ui),
  esbuild.build(core),
]);

console.log("Built worker, manifest, ui, and base-core bundles into dist/");
