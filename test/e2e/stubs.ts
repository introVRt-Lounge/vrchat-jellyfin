import { expect, type Page, type Route } from "@playwright/test";

/**
 * Network stubs for the Listen browser tests.
 *
 * Everything the SPA asks for is answered here, so the suite is offline and
 * deterministic. Anything not explicitly handled gets an empty-but-valid shape
 * rather than a 404, because the page mounts several shelves and panels that
 * are not what these tests are about.
 */

export const LIBRARY_ID = "lib-under-test";
export const GENRE = "House";

export const SAMPLE_TRACKS = [
    { itemId: "t1", name: "Emerald (original mix)", artist: "Bedrock" },
    { itemId: "t2", name: "Hack the Planet", artist: "Brooklyn Bounce" },
    { itemId: "t3", name: "Preacher Man", artist: "Green Velvet" },
];

export type StubOptions = {
    /** Fail the genre mix preview the dialog loads on open. */
    previewFails?: boolean;
    /** Status for the bake POST; 503 mimics an unconfigured analyser. */
    bakeStatus?: number;
    bakeBody?: Record<string, unknown>;
    /** Job states served in order as the dialog polls. */
    jobStates?: Array<Record<string, unknown>>;
};

const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

export async function installStubs(page: Page, options: StubOptions = {}): Promise<{ bakeRequests: unknown[] }> {
    const bakeRequests: unknown[] = [];
    let polled = 0;

    const jobStates = options.jobStates ?? [
        { jobId: "job-1", status: "baking", progress: { phase: "prepare", percent: 12, label: "Downloading track 1 of 3" } },
        { jobId: "job-1", status: "ready", proxyId: "cap-abc", expiresAt: new Date(Date.now() + 864e5).toISOString() },
    ];

    await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        const path = url.pathname;
        const method = route.request().method();

        // The app itself passes through. Navigations matter most: client routes
        // like /listen/:libraryId look exactly like API paths, and answering one
        // with JSON leaves the browser rendering "{}".
        if (route.request().resourceType() === "document") return route.continue();
        if (/\.(html|js|mjs|css|png|jpg|jpeg|svg|ico|woff2?|map)$/.test(path) || path === "/") {
            return route.continue();
        }

        if (path === "/config") {
            return json(route, {
                theme: "lounge",
                streamUrlDurations: [{ id: "24h", label: "24 hours", hours: 24, extended: false }],
                streamUrlDefaultHours: 24,
                streamUrlExtendedRoleGated: false,
                features: { listen: true },
            });
        }

        if (path === `/music/${LIBRARY_ID}/genres`) {
            return json(route, { genres: [GENRE, "Techno", "Trance"] });
        }

        // The genre mix endpoint is both the preview (GET) and the bake (POST).
        if (path === `/music/${LIBRARY_ID}/genres/${GENRE}/mix`) {
            if (method === "POST") {
                bakeRequests.push(JSON.parse(route.request().postData() || "{}"));
                if (options.bakeStatus && options.bakeStatus >= 400) {
                    return json(
                        route,
                        options.bakeBody ?? {
                            error: "DJ analyser is not configured, so tempo matching is unavailable.",
                        },
                        options.bakeStatus,
                    );
                }
                return json(
                    route,
                    options.bakeBody ?? {
                        jobId: "job-1",
                        albumId: "genre2:x",
                        status: "queued",
                        statusUrl: "/albums/jobs/job-1",
                        progress: { phase: "queued", percent: 0, label: "Queued" },
                    },
                    202,
                );
            }
            if (options.previewFails) {
                return json(route, { error: "Genre required" }, 500);
            }
            return json(route, {
                libraryId: LIBRARY_ID,
                genre: GENRE,
                coverItemId: "t1",
                tracks: SAMPLE_TRACKS,
                seed: "seed-under-test",
                count: SAMPLE_TRACKS.length,
                canExtend: false,
                max: 100,
            });
        }

        if (path.startsWith("/albums/jobs/")) {
            const state = jobStates[Math.min(polled, jobStates.length - 1)];
            polled += 1;
            return json(route, state);
        }

        // Albums, shelves, carts, ledgers: valid but empty.
        if (path.startsWith("/music/") || path.startsWith("/albums") || path.startsWith("/listen/cart")) {
            return json(route, path.includes("albums") ? [] : {});
        }
        if (path.startsWith("/img/") || path.startsWith("/api/")) {
            return route.fulfill({ status: 204, body: "" });
        }
        return json(route, {});
    });

    return { bakeRequests };
}

/** Open the genre mix dialog the way a person does: pick a genre, press the button. */
export async function openGenreMix(page: Page): Promise<void> {
    await page.goto(`/listen/${LIBRARY_ID}`);
    const start = page.getByRole("button", { name: /start genre mix/i });
    await start.waitFor();
    // The button stays disabled until a genre is chosen in the listbox.
    await page.locator('[aria-haspopup="listbox"]').first().click();
    await page.getByRole("option", { name: GENRE, exact: true }).click();
    await expect(start).toBeEnabled();
    await start.click();
    await page.getByRole("dialog").waitFor();
}
