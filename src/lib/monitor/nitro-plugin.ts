import { definePlugin } from "nitro";
import { shutdownScans, startMonitor } from "./boot.server";

export default definePlugin((nitroApp) => {
  startMonitor();
  // Closing the server stops its scans; watch runs are recorded as interrupted.
  nitroApp.hooks.hook("close", () => shutdownScans());
});
