const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    parseYoutubeWatchUrl,
    publicYoutubeHit,
    youtubeAcquireEnabled,
    youtubePasteEnabled,
} = require("../dist/youtube/youtubePaste");
const { ytdlpJsRuntimeArgs } = require("../dist/youtube/youtubeSearch");

describe("youtube paste helpers", () => {
    it("accepts watch, youtu.be, and shorts URLs and returns a canonical watch URL", () => {
        assert.equal(
            parseYoutubeWatchUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        );
        assert.equal(
            parseYoutubeWatchUrl("https://youtu.be/dQw4w9WgXcQ"),
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        );
        assert.equal(
            parseYoutubeWatchUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ"),
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        );
        assert.equal(parseYoutubeWatchUrl("not a url"), null);
    });

    it("public hits carry title, channel, watch URL, and no acquire internals", () => {
        const hit = publicYoutubeHit({
            videoId: "dQw4w9WgXcQ",
            title: "Example",
            channel: "Channel",
            durationSec: 212,
        });
        assert.equal(hit.watchUrl, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        assert.equal(hit.title, "Example");
        assert.equal("filepath" in hit, false);
        assert.equal("format" in hit, false);
    });

    it("paste stays available even when acquire is off", () => {
        assert.equal(youtubePasteEnabled({}), true);
        assert.equal(youtubePasteEnabled({ YOUTUBE_PASTE: "0" }), false);
    });

    it("acquire stays off until an inbox directory is configured", () => {
        assert.equal(youtubeAcquireEnabled({}), false);
        assert.equal(youtubeAcquireEnabled({ YOUTUBE_ACQUIRE_DIR: "/data/youtube-inbox" }), true);
        assert.equal(
            youtubeAcquireEnabled({ YOUTUBE_ACQUIRE_DIR: "/data/youtube-inbox", YOUTUBE_ACQUIRE: "0" }),
            false,
        );
    });

    it("asks the acquire binary to use Node as the JavaScript runtime", () => {
        assert.deepEqual(ytdlpJsRuntimeArgs(), ["--js-runtimes", "node"]);
    });
});
