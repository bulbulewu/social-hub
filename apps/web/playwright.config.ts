import { defineConfig, devices } from "@playwright/test";

// Playwright e2e tests (Phase 9, Prompt 9.5).
// Runs against the built web app (`vite preview`, port 4173) in DEMO
// mode — no Supabase project, no platform keys. The tests prove the
// UI flows end to end in a real browser: demo sign-in, Composer
// create/schedule, Bio page update, Settings providers list.
// Run:  pnpm --filter @social-hub/web build && pnpm --filter @social-hub/web e2e
// (needs a Playwright browser: `npx playwright install chromium`.
// If the browser cannot be downloaded in an environment, the tests
// are recorded as NOT RUN — never claimed as passing.)
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm preview --port 4173 --strictPort",
    cwd: ".",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
