/**
 * Live proof for the mix preview button, run by hand against a probe container
 * holding the real Jellyfin and the real track index.
 *
 * Not part of `npm test`: the suite's e2e specs stub the API on purpose. This
 * one exists because the preview broke in a way no stub could have caught -
 * ffmpeg could not resolve the Jellyfin hostname inside the container - and
 * "it builds" is not proof that a play button makes sound.
 *
 *   node test/e2e/mix-preview.live.mjs http://127.0.0.1:8099 <libraryId>
 */
import { chromium } from "@playwright/test";

const base = process.argv[2] || "http://127.0.0.1:8099";
const libraryId = process.argv[3];
if (!libraryId) throw new Error("usage: mix-preview.live.mjs <base> <libraryId>");

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

// The page plays through `new Audio()`, which never enters the DOM. Keep a
// handle on every instance so the test can ask whether it actually advanced.
await page.addInitScript(() => {
    const Native = window.Audio;
    window.__previews = [];
    window.Audio = function (src) {
        const a = new Native(src);
        window.__previews.push(a);
        return a;
    };
    window.Audio.prototype = Native.prototype;
});

const report = {};
await page.goto(`${base}/listen/${libraryId}/mix?genre=House`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("ul li", { timeout: 25000 });

// The count line is the claim under test: it must name the real total, not the page size.
report.countLine = (await page.locator("p", { hasText: /matches|tracks? in |^\\d+ tracks?/i }).last().innerText()).trim();
report.rowsShown = await page.locator("ul li").count();
report.firstRow = (await page.locator("ul li").first().innerText()).replace(/\n+/g, " | ");

await page.locator("ul li").first().locator("button").first().click();

// currentTime advancing is the only honest answer to "did it play?".
await page.waitForTimeout(4000);
report.audio = await page.evaluate(() => {
    const a = window.__previews && window.__previews[0];
    if (!a) return { created: false };
    return {
        created: true,
        src: a.src.replace(location.origin, ""),
        currentTime: Number(a.currentTime.toFixed(2)),
        paused: a.paused,
        readyState: a.readyState,
        errorCode: a.error ? a.error.code : null,
    };
});
report.previewErrorShown = await page.locator("[data-testid='preview-error']").count();
report.pageErrors = pageErrors;

await page.screenshot({ path: process.env.SHOT || "/tmp/mix-preview-proof.png" });
console.log(JSON.stringify(report, null, 2));
await browser.close();
