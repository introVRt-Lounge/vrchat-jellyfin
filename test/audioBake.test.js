const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, writeFile, rm, stat } = require("node:fs/promises");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const os = require("node:os");
const path = require("node:path");

const execFileAsync = promisify(execFile);

const {
    escapeConcatPath,
    buildConcatList,
    buildAlbumBakeArgs,
    bakeAlbumMp4,
    ffmpegBinary,
    ffprobeBinary,
} = require("../dist/audio/albumBake");

describe("concat list helpers", () => {
    it("escapes single quotes in concat paths", () => {
        assert.equal(escapeConcatPath("/tmp/it's.flac"), "/tmp/it'\\''s.flac");
    });

    it("writes one file line per track", () => {
        assert.equal(
            buildConcatList(["/a/01.flac", "/a/02.mp3"]),
            "file '/a/01.flac'\nfile '/a/02.mp3'\n",
        );
    });
});

describe("buildAlbumBakeArgs", () => {
    it("loops album art, concats audio, and writes faststart H.264/AAC MP4", () => {
        const args = buildAlbumBakeArgs({
            imagePath: "/tmp/cover.jpg",
            concatListPath: "/tmp/tracks.txt",
            outputPath: "/tmp/album.mp4",
            audioBitrate: 192000,
        });
        assert.equal(args[0], "-y");
        assert.ok(args.includes("-loop"));
        assert.ok(args.includes("/tmp/cover.jpg"));
        assert.ok(args.includes("concat"));
        assert.ok(args.includes("/tmp/tracks.txt"));
        assert.ok(args.includes("libx264"));
        assert.ok(args.includes("stillimage"));
        assert.ok(args.includes("aac"));
        assert.ok(args.includes("192k"));
        assert.ok(args.includes("+faststart"));
        assert.equal(args[args.length - 1], "/tmp/album.mp4");
    });
});

describe("bakeAlbumMp4", () => {
    let dir;

    before(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), "album-bake-"));
    });

    after(async () => {
        if (dir) await rm(dir, { recursive: true, force: true });
    });

    it("bakes two tones plus a still into a seekable H.264/AAC MP4", async () => {
        const ffmpeg = ffmpegBinary();
        const cover = path.join(dir, "cover.jpg");
        const a = path.join(dir, "a.wav");
        const b = path.join(dir, "b.wav");
        const out = path.join(dir, "album.mp4");

        await execFileAsync(ffmpeg, [
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=320x320:d=1",
            "-frames:v",
            "1",
            cover,
        ]);
        await execFileAsync(ffmpeg, [
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=0.4",
            a,
        ]);
        await execFileAsync(ffmpeg, [
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=660:duration=0.4",
            b,
        ]);

        const ticks = [];
        await bakeAlbumMp4({
            imagePath: cover,
            trackPaths: [a, b],
            outputPath: out,
            audioBitrate: 128000,
            onProgress: (info) => ticks.push(info),
        });
        assert.ok(ticks.length > 0);
        assert.ok(ticks.some((tick) => tick.trackIndex === 0 || tick.trackIndex === 1));
        assert.ok(ticks.every((tick) => tick.percent >= 50 && tick.percent <= 99));

        const info = await stat(out);
        assert.ok(info.size > 1000);

        const probe = await execFileAsync(ffprobeBinary(), [
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name",
            "-of",
            "json",
            out,
        ]);
        const parsed = JSON.parse(probe.stdout);
        const codecs = (parsed.streams || []).map((s) => `${s.codec_type}:${s.codec_name}`);
        assert.ok(codecs.includes("video:h264"));
        assert.ok(codecs.includes("audio:aac"));
    });
});
