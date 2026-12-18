const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    resolveSiteProfile,
    requestHostname,
} = require("../dist/webserver/siteProfile");
const { buildUiConfig } = require("../dist/webserver/uiConfig");

describe("siteProfile", () => {
    it("maps lounge hosts to full VRChat + Listen features", () => {
        const site = resolveSiteProfile("vrchat.introvrtlounge.com");
        assert.equal(site.id, "lounge");
        assert.equal(site.features.vrchatMint, true);
        assert.equal(site.features.listen, true);
        assert.equal(site.playTogetherLabel, "Watch Together");
    });

    it("maps friendplay host to Play Together only", () => {
        const site = resolveSiteProfile("friendplay.heavygee.dev");
        assert.equal(site.id, "friendplay");
        assert.equal(site.brandName, "FriendPlay");
        assert.equal(site.productName, "Play Together");
        assert.equal(site.features.vrchatMint, false);
        assert.equal(site.features.listen, false);
        assert.equal(site.features.playTogether, true);
        assert.equal(site.features.discordEmbed, false);
        assert.equal(site.discordGuildId, "1287753541661757550");
        assert.equal(site.playTogetherLabel, "Play Together");
    });

    it("strips port and prefers X-Forwarded-Host", () => {
        assert.equal(
            requestHostname({
                get(name) {
                    if (name.toLowerCase() === "x-forwarded-host") {
                        return "friendplay.heavygee.dev:443";
                    }
                    if (name.toLowerCase() === "host") return "internal:4000";
                    return undefined;
                },
            }),
            "friendplay.heavygee.dev",
        );
    });

    it("buildUiConfig applies friendplay feature gates", () => {
        const cfg = buildUiConfig({
            hostname: "friendplay.heavygee.dev",
            env: {
                DISCORD_GUILD_ID: "1103814778616557638",
                DISCORD_CHANNEL_ID: "1523973372285816943",
                UI_THEME: "lounge",
            },
        });
        assert.equal(cfg.siteId, "friendplay");
        assert.equal(cfg.theme, "default");
        assert.equal(cfg.discord, null);
        assert.equal(cfg.features.listen, false);
        assert.equal(cfg.youtubePasteEnabled, false);
        assert.equal(cfg.playTogetherLabel, "Play Together");
    });
});
