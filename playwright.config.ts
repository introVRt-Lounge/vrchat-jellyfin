import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests for the Listen mint dialog (#209).
 *
 * Every defect the operator hit in the DJ work lived in the interface, and the
 * rest of the suite sits below it. These drive the built SPA in a real browser
 * with the API stubbed, so they are fast, offline, and still exercise the thing
 * a person actually touches.
 */
const PORT = 4310;

export default defineConfig({
    testDir: "./test/e2e",
    testMatch: /.*\.spec\.ts$/,
    timeout: 30_000,
    expect: { timeout: 7_000 },
    fullyParallel: true,
    forbidOnly: Boolean(process.env.CI),
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
    use: {
        baseURL: `http://127.0.0.1:${PORT}`,
        // Failures come back watchable rather than as a stack trace.
        trace: "retain-on-failure",
        video: "retain-on-failure",
        screenshot: "only-on-failure",
    },
    projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
    webServer: {
        command: `node test/e2e/serve.mjs dist/client ${PORT}`,
        url: `http://127.0.0.1:${PORT}/index.html`,
        reuseExistingServer: !process.env.CI,
        timeout: 30_000,
    },
});
