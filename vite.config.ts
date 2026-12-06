import { defineConfig, type Plugin } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
import { keyedAddress } from "./scripts/launch-key.mjs";
import { DEFAULT_PORT } from "./scripts/listen.mjs";

/** Print the address with the launch key after Vite's own lines (see scripts/launch-key.mjs). */
function printKeyedAddress(): Plugin {
  return {
    name: "lattice-keyed-address",
    apply: "serve",
    configureServer(server) {
      const print = server.printUrls.bind(server);
      server.printUrls = () => {
        print();
        const port = server.config.server.port ?? DEFAULT_PORT;
        server.config.logger.info(
          `\n  Open Lattice at  ${keyedAddress(port)}\n  (the part after #k= is the launch key; keep it to yourself)\n`,
        );
      };
    },
  };
}

/**
 * `vite dev` has no start-up hook the built server's Nitro plugin could use, so the
 * background monitor starts on the first page request instead. Starting it again is harmless.
 */
function monitorOnFirstPage(): Plugin {
  return {
    name: "lattice-monitor-on-first-page",
    apply: "serve",
    configureServer(server) {
      let started = false;
      server.middlewares.use((req, _res, next) => {
        if (!started && req.headers.accept?.includes("text/html")) {
          started = true;
          server
            .ssrLoadModule("/src/lib/monitor/boot.server.ts")
            .then((boot) => (boot as { startMonitor: () => void }).startMonitor())
            .catch((e) => server.config.logger.error(`Lattice monitor did not start: ${e}`));
        }
        next();
      });
    },
  };
}

// Lattice serves on this computer only (localhost). Scans can only be started from
// a browser on the same machine, so there is no reason to listen on the network.
export default defineConfig(({ command, isPreview }) => ({
  server: {
    host: "localhost",
    port: DEFAULT_PORT,
  },
  preview: {
    host: "localhost",
    port: DEFAULT_PORT,
  },
  resolve: { tsconfigPaths: true },
  plugins: [
    tailwindcss(),
    tanstackStart(),
    monitorOnFirstPage(),
    printKeyedAddress(),
    // `npm run build` produces a plain Node server in .output/ that `npm start` runs.
    // A start-up plugin runs the folder-watch monitor with no page open.
    ...(command === "build" || isPreview
      ? [nitro({ preset: "node-server", plugins: ["./src/lib/monitor/nitro-plugin.ts"] })]
      : []),
    viteReact(),
  ],
}));
