import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Tenant isolation suite: needs the local Supabase stack (and, for the api/mcp tests, the app on
// OCT_TEST_APP_URL, default http://localhost:3000). See docs/runbook.md "Isolation tests".
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      // The register tests call server modules (tenantDb, register posting) directly.
      "server-only": fileURLToPath(new URL("./lib/test/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/isolation/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
