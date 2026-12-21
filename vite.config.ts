import { defineConfig } from "vite";

export default defineConfig({
  // Relative asset paths so the build works under a GitHub Pages project path.
  base: "./",
  // Required by the Anoma App SDK README for `vite dev` (WASM bindings).
  optimizeDeps: { exclude: ["@anomaorg/arm-bindings"] },
});
