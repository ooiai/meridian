import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { renderToStaticMarkup } from "react-dom/server";
import { brandIcon } from "./src/shared/brand.ts";
import { canProxy, terminalPath } from "./scripts/proxy.ts";
const favicon = renderToStaticMarkup(brandIcon("#a1b6f7"));
export default defineConfig({
  define: {
    __FAVICON__: JSON.stringify(
      "data:image/svg+xml," + encodeURIComponent(favicon),
    ),
  },
  resolve: { tsconfigPaths: true },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: "ui", test: /src[\\/]shared[\\/]ui[\\/]/ }],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.PORT ?? 8608),
    strictPort: true,
    allowedHosts: ["meridian.localhost"],
    proxy: {
      ["^" + terminalPath + "$"]: {
        target: process.env.MERIDIAN_ADMIN ?? "http://127.0.0.1:6621",
        ws: true,
        bypass: (req) => (canProxy(req.method, req.url) ? undefined : false),
        rewrite: (path) => path.slice(6),
      },
      "/apiv1/": {
        target: process.env.MERIDIAN_ADMIN ?? "http://127.0.0.1:6621",
        bypass: (req) => (canProxy(req.method, req.url) ? undefined : false),
        rewrite: (path) => path.slice(6),
      },
    },
  },
  plugins: [tailwind(), tanstackStart(), react()],
});
