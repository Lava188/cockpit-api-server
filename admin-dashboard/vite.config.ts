import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // License/document copies do not affect runtime modules; avoid Windows file locks.
    watch: { ignored: ["**/licenses/**", "**/*.md"] },
    proxy: {
      "^/admin/": { target: "http://127.0.0.1:3000", changeOrigin: false },
    },
  },
  preview: { host: "127.0.0.1", port: 4173 },
});
