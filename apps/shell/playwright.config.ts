import { defineConfig } from "@playwright/test";

// Screenshot tests against the gallery (ADR 0008). Baselines are rendered on
// Linux in the Playwright container, and CI's runner has the same OS, Chromium,
// and fonts, so fonts and anti-aliasing match. Regenerate them on GitHub with
// `node scripts/render-baselines.mjs` from the repository root (the branch must
// be pushed, and .github/workflows/screenshots.yml must be on main), or
// locally with `pnpm test:screenshots:update` (Docker); never on a
// developer's own OS.
export default defineConfig({
  testDir: "e2e",
  // One baseline per test, with no platform suffix: only Linux renders them.
  snapshotPathTemplate: "{testDir}/__screenshots__/{arg}{ext}",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  // A screenshot counts once two in a row are equal, and on a busy machine the first can be a pixel off, so the
  // check needs three. Of the tallest section, 17,000 pixels, each takes over a second on CI: Playwright's own 5 seconds
  // ran out before the third (#1092). A limit, not a pause: the check ends at the first equal pair, right or wrong.
  expect: { toHaveScreenshot: { timeout: 20_000 } },
  use: {
    baseURL: "http://localhost:5174",
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: {
    command: "pnpm exec vite --port 5174 --strictPort",
    url: "http://localhost:5174/gallery.html",
    reuseExistingServer: !process.env.CI,
  },
});
