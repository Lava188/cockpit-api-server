import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // Tauri watches its native sources separately. Keep its Windows build files out of Vite's watcher.
    watch: { ignored: ["**/src-tauri/**", "**/licenses/**", "**/*.md"] },
    proxy: {
      "^/admin/": { target: "http://127.0.0.1:3000", changeOrigin: false },
    },
  },
  preview: { host: "127.0.0.1", port: 4173 },
});
