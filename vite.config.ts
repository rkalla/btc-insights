import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const rootDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: resolve(rootDir, "web"),
  publicDir: resolve(rootDir, "public"),
  plugins: [react(), tailwindcss()],
  build: {
    outDir: resolve(rootDir, "dist"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(rootDir, "web/index.html"),
        insights: resolve(rootDir, "web/insights/index.html"),
      },
    },
  },
});
