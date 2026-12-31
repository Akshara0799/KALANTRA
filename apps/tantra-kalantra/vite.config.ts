import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

/**
 * Builds one script and one stylesheet, served at /tantra/ next to the editor
 * (serve.mjs adds them to the editor's index.html).
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: "/tantra/",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    cssCodeSplit: false,
    // The notices of the npm packages in the bundle; it ships with the panel (the desktop editor
    // builds it into the executable), and the panel's Licences button shows it.
    license: { fileName: "tantra-licenses.md" },
    rolldownOptions: {
      input: "src/main.tsx",
      output: {
        entryFileNames: "tantra-panel.js",
        chunkFileNames: "tantra-[name].js",
        assetFileNames: "tantra-panel[extname]",
      },
    },
  },
});
