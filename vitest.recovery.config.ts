import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Restore drill: run by bin/restore-drill.sh in two phases around a backup, a wipe and a restore
// of the LOCAL stack. Never point it at a real project. See docs/recovery.md.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      "server-only": fileURLToPath(new URL("./lib/test/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/recovery/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
