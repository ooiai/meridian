import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
export default defineConfig({
  resolve: { tsconfigPaths: true },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.PORT ?? 8608),
    strictPort: true,
    allowedHosts: ["meridian.localhost"],
    proxy: {
      "^/apiv1/(auth|config)/[a-z]+$": {
        target: process.env.MERIDIAN_ADMIN ?? "http://127.0.0.1:6621",
        rewrite: (path) => path.slice(6),
      },
    },
  },
  plugins: [tailwind(), tanstackStart(), react()],
});
