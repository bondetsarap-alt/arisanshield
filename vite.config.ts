import { defineConfig } from "vite";

export default defineConfig({
  // Required by the Anoma App SDK README for `vite dev` (WASM bindings).
  optimizeDeps: { exclude: ["@anomaorg/arm-bindings"] },
});
