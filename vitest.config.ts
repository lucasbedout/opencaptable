import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Same "@/..." alias as tsconfig paths.
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      // Tests run outside React Server Components; the guard package would throw.
      "server-only": fileURLToPath(new URL("./lib/test/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    // Pin "now" so time-dependent equity math (vesting %, months employed) is
    // deterministic in tests regardless of when they run.
    environment: "node",
    include: ["lib/**/*.test.ts"],
  },
});
