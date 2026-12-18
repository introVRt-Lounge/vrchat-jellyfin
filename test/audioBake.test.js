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
    buildTrackSegmentArgs,
    usesPerTrackCovers,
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

describe("per-track mix covers", () => {
    it("requires one image path per track", () => {
        assert.equal(usesPerTrackCovers(["a", "b"], 2), true);
        assert.equal(usesPerTrackCovers(["a"], 2), false);
        assert.equal(usesPerTrackCovers(undefined, 2), false);
    });

    it("builds a fixed-size still segment for concat copy", () => {
        const args = buildTrackSegmentArgs({
            imagePath: "/tmp/a.jpg",
            audioPath: "/tmp/a.wav",
            outputPath: "/tmp/seg.mp4",
            audioBitrate: 128000,
        });
        assert.ok(args.includes("/tmp/a.jpg"));
        assert.ok(args.includes("/tmp/a.wav"));
        assert.ok(args.some((arg) => String(arg).includes("720:720")));
        assert.ok(args.includes("libx264"));
        assert.ok(args.includes("128k"));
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

    it("switches stills at the track boundary when imagePaths are provided", async () => {
        const ffmpeg = ffmpegBinary();
        const red = path.join(dir, "red.jpg");
        const blue = path.join(dir, "blue.jpg");
        const a = path.join(dir, "tone-a.wav");
        const b = path.join(dir, "tone-b.wav");
        const out = path.join(dir, "mix.mp4");
        const frameA = path.join(dir, "frame-a.png");
        const frameB = path.join(dir, "frame-b.png");

        await execFileAsync(ffmpeg, [
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=200x300:d=1",
            "-frames:v",
            "1",
            red,
        ]);
        await execFileAsync(ffmpeg, [
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=400x200:d=1",
            "-frames:v",
            "1",
            blue,
        ]);
        await execFileAsync(ffmpeg, [
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=0.5",
            a,
        ]);
        await execFileAsync(ffmpeg, [
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=660:duration=0.5",
            b,
        ]);

        await bakeAlbumMp4({
            imagePath: red,
            imagePaths: [red, blue],
            trackPaths: [a, b],
            outputPath: out,
            audioBitrate: 128000,
            workDir: dir,
            durationsMs: [500, 500],
        });

        await execFileAsync(ffmpeg, ["-y", "-ss", "0.1", "-i", out, "-frames:v", "1", frameA]);
        await execFileAsync(ffmpeg, ["-y", "-ss", "0.6", "-i", out, "-frames:v", "1", frameB]);

        const sample = async (file) => {
            const probed = await execFileAsync(
                ffmpeg,
                [
                    "-v",
                    "error",
                    "-i",
                    file,
                    "-vf",
                    "scale=1:1",
                    "-frames:v",
                    "1",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "rgb24",
                    "pipe:1",
                ],
                { encoding: "buffer", maxBuffer: 1024 },
            );
            const buf = probed.stdout;
            return { r: buf[0], g: buf[1], b: buf[2] };
        };
        const first = await sample(frameA);
        const second = await sample(frameB);
        assert.ok(first.r > 150 && first.b < 80, `expected red-ish first frame, got ${JSON.stringify(first)}`);
        assert.ok(second.b > 120 && second.r < 80, `expected blue-ish second frame, got ${JSON.stringify(second)}`);
        assert.ok(first.r - second.r > 80, "still should change between tracks");
    });
});
