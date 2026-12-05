import { defineConfig } from "vitest/config";

// Tests run on plain Node, apart from the app's Vite plugins.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
