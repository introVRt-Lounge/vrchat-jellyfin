/**
 * Static server for the built SPA, used by the browser tests.
 *
 * It serves `dist/client` and falls back to index.html so client routes like
 * /listen/:libraryId resolve. Every API call is stubbed in the tests
 * themselves via Playwright routing, so this server never talks to Jellyfin.
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";

const ROOT = path.resolve(process.argv[2] || "dist/client");
const PORT = Number(process.argv[3] || 4310);

const TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
};

async function resolveFile(urlPath) {
    let clean = decodeURIComponent(urlPath.split("?")[0]);
    // The build sets base "/assets" and the app mounts dist/client there, so
    // index.html asks for /assets/index.js while the file sits at the root.
    if (clean.startsWith("/assets/")) clean = clean.slice("/assets".length);
    const candidate = path.join(ROOT, clean);
    // Keep traversal inside the build directory.
    if (!candidate.startsWith(ROOT)) return path.join(ROOT, "index.html");
    try {
        const info = await stat(candidate);
        if (info.isFile()) return candidate;
    } catch {
        // fall through to the SPA shell
    }
    return path.join(ROOT, "index.html");
}

createServer(async (req, res) => {
    const file = await resolveFile(req.url || "/");
    res.writeHead(200, {
        "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
        "Cache-Control": "no-store",
    });
    createReadStream(file).pipe(res);
}).listen(PORT, () => {
    console.log(`e2e static server on http://127.0.0.1:${PORT} serving ${ROOT}`);
});
