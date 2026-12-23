import { expect, test } from "@playwright/test";
import { GENRE, LIBRARY_ID, SAMPLE_TRACKS, installStubs, openGenreMix } from "./stubs";

/**
 * The DJ options live in this dialog, and every failure the operator hit was
 * here rather than in the bake. These drive the real interface.
 */

test.describe("genre mix dialog", () => {
    test("lists the mix and nests the DJ options", async ({ page }) => {
        await installStubs(page);
        await openGenreMix(page);

        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText(SAMPLE_TRACKS[0].name)).toBeVisible();
        await expect(dialog.getByText(SAMPLE_TRACKS[2].name)).toBeVisible();

        const crossfade = dialog.getByRole("checkbox", { name: /DJ join/i });
        const beatmatch = dialog.getByRole("checkbox", { name: /Beat-match/i });
        await expect(crossfade).toBeVisible();
        // Beatmatch only appears once the join it depends on is asked for.
        await expect(beatmatch).toHaveCount(0);

        await crossfade.check();
        await expect(beatmatch).toBeVisible();

        const continuous = dialog.getByRole("checkbox", { name: /Continuous mix/i });
        await continuous.check();
        await expect(dialog.getByRole("checkbox", { name: /running order/i })).toBeVisible();
    });

    test("sends the DJ options the operator ticked", async ({ page }) => {
        const { bakeRequests } = await installStubs(page);
        await openGenreMix(page);
        const dialog = page.getByRole("dialog");

        await dialog.getByRole("checkbox", { name: /DJ join/i }).check();
        await dialog.getByRole("checkbox", { name: /Continuous mix/i }).check();
        await dialog.getByRole("button", { name: /make one stream/i }).click();

        await expect.poll(() => bakeRequests.length).toBeGreaterThan(0);
        const body = bakeRequests[0] as Record<string, unknown>;
        expect(body.crossfade).toBe(true);
        expect(body.continuous).toBe(true);
        expect(body.reorder).toBe(true);
    });

    test("surfaces the analyser gate instead of failing silently", async ({ page }) => {
        await installStubs(page, { bakeStatus: 503 });
        await openGenreMix(page);
        const dialog = page.getByRole("dialog");

        await dialog.getByRole("checkbox", { name: /DJ join/i }).check();
        await dialog.getByRole("button", { name: /make one stream/i }).click();

        await expect(dialog.getByRole("alert")).toContainText(/analyser is not configured/i);
    });

    test("reaches a capability URL on the happy path", async ({ page }) => {
        await installStubs(page);
        await openGenreMix(page);
        const dialog = page.getByRole("dialog");

        await dialog.getByRole("button", { name: /make one stream/i }).click();
        await expect(dialog.locator("input[readonly]")).toHaveValue(/\/v\/cap-abc/, { timeout: 15_000 });
    });
});

test.describe("a failed preview must not read as a failed bake", () => {
    test("names the track list as the thing that failed, not the bake", async ({ page }) => {
        await installStubs(page, { previewFails: true });
        await openGenreMix(page);
        const dialog = page.getByRole("dialog");

        // A preview that could not load is not a bake that died, and the two
        // used to land in the same red slot with no way to tell them apart.
        const notice = dialog.getByRole("status");
        await expect(notice).toContainText(/track list unavailable/i);
        await expect(dialog.getByRole("alert")).toHaveCount(0);
    });

    test("a bake started after a failed preview is not reported as failed", async ({ page }) => {
        await installStubs(page, {
            previewFails: true,
            jobStates: [
                { jobId: "job-1", status: "baking", progress: { phase: "prepare", percent: 7, label: "Downloading track 1 of 20" } },
                { jobId: "job-1", status: "baking", progress: { phase: "join", percent: 61, label: "Reading beat grids" } },
                { jobId: "job-1", status: "ready", proxyId: "cap-abc", expiresAt: new Date(Date.now() + 864e5).toISOString() },
            ],
        });
        await openGenreMix(page);
        const dialog = page.getByRole("dialog");

        await dialog.getByRole("button", { name: /make one stream/i }).click();

        // The bake is healthy underneath: it must reach a URL, nothing may claim
        // it died, and while it runs the notice must say so plainly.
        await expect(dialog.getByRole("status")).toContainText(/bake is still running/i);
        await expect(dialog.locator("input[readonly]")).toHaveValue(/\/v\/cap-abc/, { timeout: 15_000 });
        await expect(dialog.getByRole("alert")).toHaveCount(0);
    });

    test("keeps the track list of a bake already in flight", async ({ page }) => {
        // Preview works on open, then starts failing: a later refresh must not
        // blank the list of tracks the operator is watching bake.
        let previewCalls = 0;
        await page.route("**/*", async (route) => {
            const url = new URL(route.request().url());
            if (url.pathname === `/music/${LIBRARY_ID}/genres/${GENRE}/mix` && route.request().method() === "GET") {
                previewCalls += 1;
                if (previewCalls > 1) {
                    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Genre required" }) });
                }
            }
            return route.fallback();
        });
        await installStubs(page, {
            jobStates: [
                { jobId: "job-1", status: "baking", progress: { phase: "prepare", percent: 9, label: "Downloading track 1 of 3" } },
                { jobId: "job-1", status: "baking", progress: { phase: "join", percent: 55, label: "Reading beat grids" } },
                { jobId: "job-1", status: "ready", proxyId: "cap-abc", expiresAt: new Date(Date.now() + 864e5).toISOString() },
            ],
        });
        await openGenreMix(page);
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText(SAMPLE_TRACKS[0].name)).toBeVisible();

        await dialog.getByRole("button", { name: /make one stream/i }).click();
        await expect(dialog.locator("input[readonly]")).toHaveValue(/\/v\/cap-abc/, { timeout: 15_000 });
        // The list the operator was watching is still there.
        await expect(dialog.getByText(SAMPLE_TRACKS[0].name)).toBeVisible();
    });
});
