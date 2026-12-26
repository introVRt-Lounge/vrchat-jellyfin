import { expect, test, type Page } from "@playwright/test";
import { LIBRARY_ID, installStubs } from "./stubs";

/**
 * Does the page render at all?
 *
 * The Listen page shipped blank twice. Both times the suite was green, because
 * everything below this line checks pure functions and source text, and a
 * render crash is only visible by rendering. React unmounts the whole tree on a
 * throw, so one bad field in one shelf takes the entire page with it - which is
 * exactly what happened, and what nothing caught.
 *
 * These assert the floor: the page paints, and nothing threw while it did.
 */

/** Any uncaught error during render is the failure these tests exist to catch. */
function watchForCrashes(page: Page): string[] {
    const crashes: string[] = [];
    page.on("pageerror", (error) => crashes.push(error.message));
    return crashes;
}

test.describe("Listen pages render", () => {
    test("the library page paints its albums without throwing", async ({ page }) => {
        const crashes = watchForCrashes(page);
        await installStubs(page);

        await page.goto(`/listen/${LIBRARY_ID}`);
        await page.waitForLoadState("networkidle");

        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        const body = (await page.locator("body").innerText()).trim();
        expect(body.length, "a blank body is the bug this test exists for").toBeGreaterThan(50);
        expect(crashes, `page threw during render: ${crashes[0] ?? ""}`).toEqual([]);
    });

    /**
     * The actual outage: history rows written before the record-a-tape rename
     * carry `pressed`/`pressedAt`. The shelf read a field those rows do not
     * have, threw on `undefined.length`, and blanked the page. Serving the old
     * shape here is the regression test for that whole class.
     */
    test("survives a history row in the pre-rename shape", async ({ page }) => {
        const crashes = watchForCrashes(page);
        await installStubs(page);
        await page.route("**/listen/ledger/recent*", (route) =>
            route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    tapes: [
                        {
                            id: "legacy-1",
                            bakeKey: "cart1:abc",
                            kind: "cart",
                            label: "Mix cart: Old Row",
                            requested: [{ itemId: "t1", name: "Old Row", artist: "Before" }],
                            // Deliberately the old names, with no `recorded`.
                            pressed: [{ itemId: "t1", name: "Old Row", artist: "Before" }],
                            skipped: [],
                            visualize: false,
                            crossfadeMs: 0,
                            proxyId: "cap-legacy",
                            pressedAt: "2026-12-23T00:15:46.000Z",
                            expiresAt: null,
                            status: "live",
                        },
                    ],
                }),
            }),
        );

        await page.goto(`/listen/${LIBRARY_ID}`);
        await page.waitForLoadState("networkidle");

        const body = (await page.locator("body").innerText()).trim();
        expect(body.length, "a legacy row must not blank the page").toBeGreaterThan(50);
        expect(crashes, `legacy ledger row crashed the page: ${crashes[0] ?? ""}`).toEqual([]);
    });

    test("a malformed history row degrades its own line, not the page", async ({ page }) => {
        const crashes = watchForCrashes(page);
        await installStubs(page);
        await page.route("**/listen/ledger/recent*", (route) =>
            route.fulfill({
                status: 200,
                contentType: "application/json",
                // Missing every array a row is supposed to carry.
                body: JSON.stringify({ tapes: [{ id: "junk-1", label: "Junk", status: "live" }] }),
            }),
        );

        await page.goto(`/listen/${LIBRARY_ID}`);
        await page.waitForLoadState("networkidle");

        const body = (await page.locator("body").innerText()).trim();
        expect(body.length).toBeGreaterThan(50);
        expect(crashes, `a junk row crashed the page: ${crashes[0] ?? ""}`).toEqual([]);
    });

    test("the build-a-mix page paints without throwing", async ({ page }) => {
        const crashes = watchForCrashes(page);
        await installStubs(page);

        await page.goto(`/listen/${LIBRARY_ID}/mix`);
        await page.waitForLoadState("networkidle");

        await expect(page.getByRole("heading", { name: /build a mix/i })).toBeVisible();
        expect(crashes, `build-a-mix threw: ${crashes[0] ?? ""}`).toEqual([]);
    });
});
