import { defineConfig } from "vitest/config";

// Unit tests only (src/**/*.test.ts). The Playwright e2e spec in e2e/
// must NOT be picked up by vitest — it runs via `pnpm e2e`.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
