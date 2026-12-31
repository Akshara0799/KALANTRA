import { defineConfig } from "vite";

// The browser app talks to the Tantra gateway through /api, so no CORS setup is needed.
export default defineConfig({
  server: {
    port: 5173,
    proxy: { "/api": `http://localhost:${process.env.GATEWAY_PORT || 8787}` },
  },
});
