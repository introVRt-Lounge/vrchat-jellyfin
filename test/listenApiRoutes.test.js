const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { isSpaClientPath } = require("../dist/webserver/spaFallback");

const server = fs.readFileSync(path.join(__dirname, "../src/webserver/index.ts"), "utf8");

/**
 * Every express route registered in the webserver, flagged by whether it
 * deliberately serves the React shell. Shell routes are supposed to be
 * SPA-shaped; data routes must not be.
 */
function registeredRoutes() {
    const routes = [];
    const pattern = /app\.(get|post|put|delete|patch)\("([^"]+)"([^\n]*)/g;
    let match;
    while ((match = pattern.exec(server)) !== null) {
        routes.push({
            method: match[1],
            routePath: match[2],
            servesShell: match[3].includes("sendSpaShell"),
        });
    }
    return routes;
}

/** Express params stand in for a real segment when testing path shape. */
function concreteForm(routePath) {
    return routePath.replace(/:[A-Za-z0-9_]+/g, "sample");
}

describe("API routes versus the SPA deep-link route", () => {
    const routes = registeredRoutes();

    it("finds the routes at all, so this test cannot pass vacuously", () => {
        assert.ok(routes.length > 20, `expected many routes, found ${routes.length}`);
        assert.ok(routes.some((r) => r.routePath === "/listen/cart/stream" && !r.servesShell));
        assert.ok(routes.some((r) => r.routePath === "/listen/ledger/recent" && !r.servesShell));
        // The shell routes must be recognised as such, or the guard below is toothless.
        assert.ok(routes.some((r) => r.routePath === "/listen/:libraryId" && r.servesShell));
        assert.ok(routes.some((r) => r.routePath === "/album/:albumId" && r.servesShell));
    });

    /**
     * `/listen/:libraryId` serves the React shell, so a one-segment API path
     * under /listen answers 200 text/html the moment registration order shifts.
     * A caller sees success and unparseable content - the worst kind of bug.
     */
    it("keeps every data route out of the shape the SPA matcher claims", () => {
        const swallowed = routes
            .filter((route) => !route.servesShell)
            .filter((route) => isSpaClientPath(concreteForm(route.routePath)))
            .map((route) => `${route.method.toUpperCase()} ${route.routePath}`);
        assert.deepEqual(
            swallowed,
            [],
            `these API routes are SPA-shaped and will be served the React shell: ${swallowed.join(", ")}`,
        );
    });

    it("still treats the real client paths as client paths", () => {
        assert.equal(isSpaClientPath("/listen"), true);
        assert.equal(isSpaClientPath("/listen/7e64e319657a9516ec78490da03edccb"), true);
        assert.equal(isSpaClientPath("/album/abc123"), true);
    });

    it("no longer claims the ledger path", () => {
        assert.equal(isSpaClientPath("/listen/ledger"), true, "the old one-segment path was the hazard");
        assert.equal(isSpaClientPath("/listen/ledger/recent"), false);
    });
});
