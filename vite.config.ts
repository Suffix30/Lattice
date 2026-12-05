import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

// Lattice serves on this computer only (localhost). Scans can only be started from
// a browser on the same machine, so there is no reason to listen on the network.
export default defineConfig(({ command, isPreview }) => ({
  server: {
    host: "localhost",
    port: 8080,
  },
  preview: {
    host: "localhost",
    port: 8080,
  },
  resolve: { tsconfigPaths: true },
  plugins: [
    tailwindcss(),
    tanstackStart(),
    // `npm run build` produces a plain Node server in .output/ that `npm start` runs.
    // A start-up plugin runs the folder-watch monitor with no page open.
    ...(command === "build" || isPreview
      ? [nitro({ preset: "node-server", plugins: ["./src/lib/monitor/nitro-plugin.ts"] })]
      : []),
    viteReact(),
  ],
}));
