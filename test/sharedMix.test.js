const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const WebSocket = require("ws");
const { createActivityServer, RECORD_GAP_MS } = require("../dist/discordActivity/server");
const rules = require("../dist/discordActivity/mixRoom");

const api = {
    exchangeCode: async (code) => `token-${code}`,
    userId: async (token) => `id-${token.slice("token-".length)}`,
    member: async (token) => ({ name: token.slice("token-".length), canHost: token.startsWith("token-host") }),
    isInInstance: async () => true,
};

const track = (itemId, song = itemId) => ({ itemId, song, name: itemId, artist: "A", bpm: 120, runtimeMs: 200_000 });

function fakeLibrary(dir) {
    const library = {
        recordings: [],
        shelf: [],
        /** What was shared, with who added each track. */
        shared: [],
        share: async (id, addedBy) => {
            library.shared.push(id);
            const by = (itemId) => ({ name: itemId, artist: "A", startMs: 0, by: addedBy[itemId] });
            library.shelf.unshift({ id, title: id, filePath: __filename, totalMs: 60_000, tracks: [by("one")] });
        },
        state: { state: "working", percent: 10, label: "Getting the tracks ready" },
        search: (q) => [track(`${q}1`)],
        track: (id) => (id.startsWith("nope") ? null : track(id, id.replace(/-v2$/, ""))),
        plan: async (ids) => ({
            totalMs: ids.length * 1000,
            joins: ids.slice(1).map((toId, i) => ({ fromId: ids[i], toId, label: "Blend", weak: false })),
        }),
        join: async () => path.join(dir, "join.wav"),
        gone: new Set(),
        missing: async (id) => library.gone.has(id),
        preview: async () =>
            new ReadableStream({
                start(controller) {
                    for (let i = 0; i < 6; i++) controller.enqueue(new Uint8Array(100_000));
                    controller.close();
                },
            }),
        songMix: async (id) => ({
            tracks: [track(id), ...Array.from({ length: 12 }, (_, i) => track(`s${i}`))],
            reachedTarget: true,
        }),
        record(ids, mayEncode, contributors, shifts) {
            if (!mayEncode) return { resting: true };
            library.credited = contributors;
            library.recordings.push(ids);
            library.shifted = shifts;
            return { poll: () => library.state };
        },
    };
    return library;
}

async function start(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mix-"));
    fs.writeFileSync(path.join(dir, "join.wav"), "wav");
    fs.writeFileSync(path.join(dir, "mix.mp4"), "mixed");
    let clock = 1_000_000;
    const library = fakeLibrary(dir);
    const server = createActivityServer({
        clientId: "1",
        api,
        shelf: () => library.shelf,
        library,
        staticDir: dir,
        now: () => clock,
        // A shorter ping drops the socket before a busy machine can answer it.
        heartbeatMs: 200,
        recordPollMs: 10,
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const sockets = [];
    t.after(() => {
        sockets.forEach((ws) => ws.terminate());
        server.closeAllConnections();
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const join = async (code) => {
        const res = await fetch(`${base}/api/session`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ code, instanceId: "i-1" }),
        });
        const { session } = await res.json();
        const ws = new WebSocket(`${base.replace("http", "ws")}/ws/${session}`);
        sockets.push(ws);
        const person = { session, ws, mix: null, notices: [], tape: null };
        ws.on("message", (raw) => {
            const message = JSON.parse(String(raw));
            if (message.type === "notice") person.notices.push(message.text);
            if (message.type === "room") Object.assign(person, { mix: message.mix, tape: message.tape, raw: String(raw) });
        });
        person.send = (m) => ws.send(JSON.stringify(m));
        await until(() => person.mix);
        return person;
    };
    return { base, join, library, server, tick: (ms) => (clock += ms) };
}

async function until(check) {
    for (let i = 0; i < 2000; i++) {
        if (check()) return;
        await new Promise((r) => setTimeout(r, 5));
    }
    assert.fail("never happened");
}

const ids = (person) => person.mix.tracks.map((t) => t.itemId);

test("everyone builds one mix, with names and no user ids", async (t) => {
    const { join } = await start(t);
    const ash = await join("ash");
    const ren = await join("ren");
    ash.send({ type: "add", itemId: "one" });
    ren.send({ type: "add", itemId: "two" });
    await until(() => ash.mix.tracks.length === 2 && ren.mix.joins[0]?.label === "Blend");
    assert.deepEqual(ash.mix.tracks.map((x) => [x.by, x.mine]), [["ash", true], ["ren", false]]);
    assert.ok(!ren.raw.includes("id-ash"));

    ren.send({ type: "add", itemId: "one-v2" });
    await until(() => ren.notices.length === 1);
    assert.match(ren.notices[0], /ash already added/);
    ren.send({ type: "add", itemId: "nope" });
    await until(() => ren.notices.length === 2);
    ren.send({ type: "remove", itemId: "one" });
    await until(() => ren.notices.length === 3);
    assert.deepEqual(ids(ren), ["one", "two"]);

    ren.send({ type: "vote", fromId: "one", toId: "two", vote: -1 });
    ash.send({ type: "vote", fromId: "one", toId: "two", vote: 1 });
    await until(() => ren.mix.joins[0].up === 1 && ren.mix.joins[0].down === 1);
    assert.equal(ren.mix.joins[0].mine, -1);

    ren.send({ type: "move", itemId: "two", by: -1 });
    await until(() => ids(ash)[0] === "two");
});

test("only someone with the role hosts, and only the host records", async (t) => {
    const { join, library, server, tick, base } = await start(t);
    const ash = await join("ash");
    assert.equal(ash.mix.host, null);
    const host = await join("host-kit");
    await until(() => ash.mix.host === "host-kit");
    ash.send({ type: "add", itemId: "one" });
    ash.send({ type: "add", itemId: "two" });
    await until(() => host.mix.tracks.length === 2);
    assert.equal(server.playingListeners(), 2, "a restart would lose the mix");

    ash.send({ type: "record" });
    await until(() => ash.notices.length === 1);
    assert.equal(library.recordings.length, 0);

    host.send({ type: "record" });
    await until(() => ash.mix.recording);
    assert.deepEqual(library.recordings, [["one", "two"]]);
    assert.deepEqual(
        library.credited.map((c) => [c.name, c.discordUserId, c.role]),
        [["host-kit", "id-host-kit", "recorded"], ["ash", "id-ash", "recorded"]],
    );
    ash.send({ type: "add", itemId: "three" });
    await until(() => ash.notices.length === 2);

    library.state = { state: "ready", tape: { id: "r1" } };
    await until(() => ash.tape?.id === "r1");
    assert.equal(ash.tape.tracks[0].by, "id-ash");
    assert.ok(!ash.raw.includes("filePath"));

    library.state = { state: "working", percent: 0, label: "" };
    host.send({ type: "record" });
    await until(() => host.notices.length === 1);
    assert.match(host.notices[0], /try again in/);
    assert.equal(library.recordings.length, 1, "nothing was encoded");
    tick(RECORD_GAP_MS);
    host.send({ type: "record" });
    await until(() => host.mix.recording);
});

test("the host's seat is held for a minute, then passes on", () => {
    const mix = rules.emptyMix();
    const a = { userId: "a", name: "a", canHost: true };
    const b = { userId: "b", name: "b", canHost: true };
    rules.settleHost(mix, [a, b], 0);
    assert.equal(mix.hostId, "a");
    rules.settleHost(mix, [b], rules.HOST_GRACE_MS - 1);
    assert.equal(mix.hostId, "a");
    rules.settleHost(mix, [b], rules.HOST_GRACE_MS);
    assert.equal(mix.hostId, "b");
});

test("one person can only fill part of the mix", () => {
    const mix = rules.emptyMix();
    const who = { userId: "a", name: "a", canHost: false };
    for (let i = 0; i < rules.MIX_MAX_PER_PERSON; i++) assert.equal(rules.addTrack(mix, who, track(`t${i}`)), null);
    assert.match(rules.addTrack(mix, who, track("more")), /most one person/);
});

test("search, previews and joins need a session and are limited", async (t) => {
    const { base, join } = await start(t);
    for (const route of ["/api/mix/guess/search?q=a", "/media/guess/preview/one", "/media/guess/join/0?rev=0"]) {
        assert.equal((await fetch(base + route)).status, 401, route);
    }
    const ash = await join("ash");
    const found = await (await fetch(`${base}/api/mix/${ash.session}/search?q=a`)).json();
    assert.equal(found.tracks[0].itemId, "a1");
    assert.equal(found.tracks[0].song, undefined);
    for (let i = 1; i < 20; i++) await fetch(`${base}/api/mix/${ash.session}/search?q=a`);
    assert.equal((await fetch(`${base}/api/mix/${ash.session}/search?q=a`)).status, 429);

    assert.equal((await fetch(`${base}/media/${ash.session}/preview/nope`)).status, 404);
    const clip = await (await fetch(`${base}/media/${ash.session}/preview/one`)).arrayBuffer();
    assert.equal(clip.byteLength, 360_000, "cut to thirty seconds");

    ash.send({ type: "add", itemId: "one" });
    ash.send({ type: "add", itemId: "two" });
    await until(() => ash.mix.tracks.length === 2);
    assert.equal((await fetch(`${base}/media/${ash.session}/join/0?rev=1`)).status, 409);
    assert.equal(await (await fetch(`${base}/media/${ash.session}/join/0?rev=2`)).text(), "wav");
    assert.equal((await fetch(`${base}/media/${ash.session}/join/1?rev=2`)).status, 409);
});

test("a track whose file has gone says so, cannot be added again, and blocks recording", async (t) => {
    const { base, join, library } = await start(t);
    const host = await join("host");
    library.preview = async () => null;
    assert.equal((await fetch(`${base}/media/${host.session}/preview/two`)).status, 502, "a passing fault");
    library.gone.add("one");
    assert.equal((await fetch(`${base}/media/${host.session}/preview/one`)).status, 404);
    await until(() => host.mix.missing.includes("one") && host.notices.length === 1);
    assert.match(host.notices[0], /one is not available: its file is missing/);
    host.send({ type: "add", itemId: "one" });
    await until(() => host.notices.length === 2);
    assert.equal(host.mix.tracks.length, 0);

    // It goes after it was added: recording looks again and refuses.
    host.send({ type: "add", itemId: "two" });
    host.send({ type: "add", itemId: "three" });
    await until(() => host.mix.tracks.length === 2);
    library.gone.add("three");
    host.send({ type: "record" });
    await until(() => host.notices.length === 3);
    assert.match(host.notices[2], /three is not available.*Remove it to record/);
    assert.equal(library.recordings.length, 0);
    await until(() => host.mix.missing.includes("three"));
});

test("while a tape plays only the host changes it", async (t) => {
    const { join, library } = await start(t);
    const tape = (id) => ({ id, title: id, filePath: __filename, tracks: [], totalMs: 60_000 });
    library.shelf.push(tape("one"), tape("two"));
    const host = await join("host");
    const ash = await join("ash");
    ash.send({ type: "tape", tapeId: "one" });
    await until(() => host.tape?.id === "one");
    ash.send({ type: "tape", tapeId: "two" });
    await until(() => ash.notices.length === 1);
    assert.match(ash.notices[0], /Only the host/);
    host.send({ type: "tape", tapeId: "two" });
    await until(() => ash.tape.id === "two");
    ash.send({ type: "pause" });
    ash.send({ type: "tape", tapeId: "one" });
    await until(() => ash.tape.id === "one");
});

test("anyone fills an empty mix from a song; replacing one is the host's, and can be undone", async (t) => {
    const { join } = await start(t);
    const ash = await join("ash");
    ash.send({ type: "songmix", itemId: "seed" });
    await until(() => ash.mix.tracks.length === 13);
    assert.equal(ids(ash)[0], "seed");
    assert.equal(ash.mix.canUndo, false);
    // Thirteen generated tracks are not ash's ten.
    ash.send({ type: "add", itemId: "mine" });
    await until(() => ash.mix.tracks.length === 14);

    ash.send({ type: "songmix", itemId: "other" });
    await until(() => ash.notices.some((n) => /Only the host/.test(n)));

    const host = await join("host-kit");
    await until(() => host.mix?.youHost);
    host.send({ type: "songmix", itemId: "other" });
    await until(() => ids(host)[0] === "other" && host.mix.canUndo);
    assert.ok(!ids(host).includes("mine"));
    ash.send({ type: "add", itemId: "later" });
    await until(() => ids(host).includes("later"));
    ash.send({ type: "undo" });
    await until(() => ash.notices.some((n) => /Only the host can undo/.test(n)));
    host.send({ type: "undo" });
    await until(() => ids(host)[0] === "seed");
    assert.deepEqual(ids(host).slice(-2), ["mine", "later"]);
    assert.equal(host.mix.canUndo, false);
});

test("a mix is reordered and key shifted as planned, and recorded that way", async (t) => {
    const { join, library } = await start(t);
    const asked = [];
    library.plan = async (list, fixed) => {
        asked.push(fixed);
        const order = list.length === 3 && !fixed.length ? [list[0], list[2], list[1]] : undefined;
        return { totalMs: 1, joins: [], order, shifts: [{ from: list[0], to: "c" }] };
    };
    const host = await join("host-kit");
    for (const itemId of ["a", "b", "c"]) host.send({ type: "add", itemId });
    await until(() => ids(host).join() === "a,c,b");
    // A track moved by hand stays: it and the one it passed are both held.
    host.send({ type: "move", itemId: "b", by: -1 });
    await until(() => ids(host).join() === "a,b,c" && asked.at(-1).length === 2);
    host.send({ type: "record" });
    await until(() => host.mix.recording);
    assert.deepEqual(library.recordings, [["a", "b", "c"]]);
    assert.deepEqual(library.shifted, [{ from: "a", to: "c" }]);
});
