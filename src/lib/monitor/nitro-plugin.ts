import { definePlugin } from "nitro";
import { startMonitor, stopMonitor } from "./boot.server";

export default definePlugin((nitroApp) => {
  startMonitor();
  nitroApp.hooks.hook("close", () => stopMonitor());
});
