// Public image URL helpers (run after `npx tsc`)
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    buildPublicImageUrl,
    buildUpstreamImageUrl,
    imageCacheControl,
    imageEtag,
    isAllowedImageType,
    sanitizeImageQuery,
} = require("../dist/jellyfin/imageUrl");

describe("image URL helpers (no client-visible secrets)", () => {
    it("buildPublicImageUrl returns app-relative /img path without api_key or host", () => {
        const url = buildPublicImageUrl("abc123", "Primary", {
            tag: "tag1",
            maxWidth: 300,
            maxHeight: 450,
        });
        assert.ok(url.startsWith("/img/abc123?"), url);
        assert.equal(url.includes("api_key"), false);
        assert.equal(url.includes("jellyfin"), false);
        assert.equal(url.includes("8096"), false);
        assert.match(url, /type=Primary/);
        assert.match(url, /tag=tag1/);
        assert.match(url, /maxWidth=300/);
        assert.match(url, /maxHeight=450/);
    });

    it("buildPublicImageUrl returns null when itemId empty", () => {
        assert.equal(buildPublicImageUrl("", "Primary"), null);
    });

    it("buildPublicImageUrl rejects disallowed image types", () => {
        assert.equal(buildPublicImageUrl("abc", "../etc"), null);
        assert.equal(buildPublicImageUrl("abc", "NotAType"), null);
    });

    it("buildUpstreamImageUrl puts api_key only on server-side Jellyfin URL", () => {
        const url = buildUpstreamImageUrl("http://jellyfin:8096", "item1", "Primary", "SECRET", {
            tag: "t",
            maxWidth: 300,
            maxHeight: 450,
        });
        assert.ok(url.startsWith("http://jellyfin:8096/Items/item1/Images/Primary?"));
        assert.match(url, /api_key=SECRET/);
        assert.match(url, /tag=t/);
    });

    it("isAllowedImageType allowlists Jellyfin image types", () => {
        assert.equal(isAllowedImageType("Primary"), true);
        assert.equal(isAllowedImageType("Thumb"), true);
        assert.equal(isAllowedImageType("primary"), false);
        assert.equal(isAllowedImageType(""), false);
    });

    it("sanitizeImageQuery clamps dimensions and drops junk", () => {
        const q = sanitizeImageQuery({
            type: "Primary",
            tag: "ok",
            maxWidth: "99999",
            maxHeight: "abc",
            evil: "1",
        });
        assert.equal(q.imageType, "Primary");
        assert.equal(q.tag, "ok");
        assert.equal(q.maxWidth, 2048);
        assert.equal(q.maxHeight, 450); // invalid height falls back to default
        assert.equal("evil" in q, false);
    });

    it("sanitizeImageQuery defaults dimensions when omitted", () => {
        const q = sanitizeImageQuery({ type: "Primary" });
        assert.equal(q.maxWidth, 300);
        assert.equal(q.maxHeight, 450);
    });
});

describe("artwork caching", () => {
    it("overrides a Cache-Control that states no lifetime", () => {
        // This is the whole bug: Jellyfin answers with a bare `public`, and the
        // old code did `upstream || "public, max-age=86400"`. A non-empty string
        // is truthy, so our default never applied and the browser re-fetched
        // every album cover on every visit.
        assert.match(imageCacheControl("public", { tagged: false }), /max-age=86400/);
        assert.match(imageCacheControl("", { tagged: false }), /max-age=86400/);
        assert.match(imageCacheControl(null, { tagged: false }), /max-age=86400/);
        assert.match(imageCacheControl(undefined, { tagged: false }), /max-age=86400/);
    });

    it("defers to upstream when upstream actually states one", () => {
        assert.equal(imageCacheControl("public, max-age=60", { tagged: false }), "public, max-age=60");
        assert.equal(imageCacheControl("s-maxage=30", { tagged: true }), "s-maxage=30");
        // "no-cache" states no lifetime, but it is a real instruction - we
        // must not promise a year of freshness over the top of it.
        assert.equal(imageCacheControl("no-cache", { tagged: true }), "no-cache");
        assert.equal(imageCacheControl("private", { tagged: true }), "private");
        assert.equal(imageCacheControl("no-store", { tagged: false }), "no-store");
    });

    it("caches tagged art hard, because the tag names the bytes", () => {
        const cc = imageCacheControl("public", { tagged: true });
        assert.match(cc, /max-age=31536000/);
        assert.match(cc, /immutable/);
    });

    it("does not let 'max-age' inside another token count as a lifetime", () => {
        assert.match(imageCacheControl("no-max-age-here", { tagged: false }), /max-age=86400/);
    });

    it("gives tagged art a token that changes with the tag and the size", () => {
        const base = { imageType: "Primary", tag: "abc", maxWidth: 300, maxHeight: 300 };
        assert.notEqual(imageEtag("i1", base), imageEtag("i1", { ...base, tag: "def" }));
        assert.notEqual(imageEtag("i1", base), imageEtag("i1", { ...base, maxWidth: 160 }));
        assert.notEqual(imageEtag("i1", base), imageEtag("i2", base));
        assert.equal(imageEtag("i1", base), imageEtag("i1", { ...base }));
    });

    it("reads imageType as well as type, so Backdrop is not served as Primary", () => {
        // Every hand-rolled URL in the React tree sends imageType=...; only
        // buildPublicImageUrl sends type=. Reading one meant the other silently
        // fell through to the Primary default.
        assert.equal(sanitizeImageQuery({ imageType: "Backdrop" }).imageType, "Backdrop");
        assert.equal(sanitizeImageQuery({ type: "Backdrop" }).imageType, "Backdrop");
        assert.equal(sanitizeImageQuery({ imageType: "Nonsense" }), null);
    });
});
