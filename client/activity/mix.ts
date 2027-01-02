/** The "Your mix" view: one running order everyone in the Activity builds (#422). */

export type MixView = {
    rev: number;
    totalMs: number;
    host: string | null;
    youHost: boolean;
    tracks: Array<{
        itemId: string;
        name: string | null;
        artist: string | null;
        bpm: number | null;
        runtimeMs: number;
        by: string;
        mine: boolean;
    }>;
    joins: Array<{ label: string; weak: boolean; up: number; down: number; mine: number }>;
    recording: { percent: number; label: string } | null;
    /** A mix is being made from a song. */
    making: boolean;
    canUndo: boolean;
    /** Track ids whose file the server found to be gone. */
    missing: string[];
};

type Found = { itemId: string; name: string | null; artist: string | null; bpm: number | null };

type Options = {
    send: (message: object) => void;
    session: () => string;
    /** A clip started or stopped, so the tape can step aside. */
    onClip: (playing: boolean) => void;
};

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

function button(label: string, title: string, onclick: () => void, className = "ghost") {
    const node = make("button", className, label);
    node.type = "button";
    node.title = title;
    node.setAttribute("aria-label", title);
    node.onclick = onclick;
    return node;
}

function titles(name: string | null, detail: string) {
    const box = make("span", "t");
    box.append(make("b", "", name ?? "Untitled"), make("small", "", detail));
    return box;
}

export function mixView(options: Options) {
    const query = el<HTMLInputElement>("mix-search");
    const results = el("mix-results");
    const order = el("mix-order");
    const foot = el("mix-foot");
    const heading = el("mix-heading");
    const said = el("mix-notice");
    const clip = new Audio();
    let mix: MixView | null = null;
    let found: Found[] = [];
    let playing = "";
    let noticeTimer = 0;
    let searchTimer = 0;
    let asked = 0;

    const notice = (text: string) => {
        said.textContent = text;
        window.clearTimeout(noticeTimer);
        noticeTimer = window.setTimeout(() => (said.textContent = ""), 6000);
    };

    const stop = () => {
        if (!playing) return;
        playing = "";
        clip.pause();
        clip.removeAttribute("src");
        options.onClip(false);
        draw();
    };

    /** One clip at a time; pressing it again stops it. */
    const play = (key: string, url: string) => {
        const same = playing === key;
        stop();
        if (same) return;
        playing = key;
        clip.src = url;
        options.onClip(true);
        clip.play().catch(() => undefined);
        draw();
    };
    clip.onended = stop;
    clip.onerror = () => {
        if (!playing) return;
        const id = playing.startsWith("t:") ? playing.slice(2) : "";
        stop();
        // The server says so itself when the file is gone; give that word time to land.
        window.setTimeout(() => {
            if (!mix?.missing.includes(id)) notice("That cannot be played just now. Try again in a moment.");
        }, 500);
    };

    /** A track's name with what is wrong where its artist would be. */
    const missingTitles = (name: string | null, why: string) => {
        const block = titles(name, why);
        block.lastElementChild?.classList.add("warn");
        return block;
    };

    const clipButton = (key: string, label: string, title: string, url: () => string) =>
        button(playing === key ? "■ stop" : label, title, () => play(key, url()));

    async function search() {
        const q = query.value.trim();
        const mine = ++asked;
        if (!q) {
            found = [];
            return draw();
        }
        const res = await fetch(`/api/mix/${options.session()}/search?q=${encodeURIComponent(q)}`).catch(() => null);
        const body = await res?.json().catch(() => ({}));
        if (mine !== asked) return;
        if (!res?.ok) return notice(body?.error ?? "Search did not work. Try again.");
        found = body.tracks;
        if (!found.length) notice("Nothing in the library matches that.");
        draw();
    }
    query.oninput = () => {
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(search, 400);
    };

    function draw() {
        if (!mix) return;
        const current = mix;
        const locked = Boolean(current.recording);

        results.replaceChildren(
            ...found.map((track) => {
                const row = make("div", "row");
                const inMix = current.tracks.find((t) => t.itemId === track.itemId);
                const bpm = track.bpm ? ` · ${Math.round(track.bpm)} BPM` : "";
                if (current.missing.includes(track.itemId)) {
                    row.append(missingTitles(track.name, "Not available: its file is missing"));
                    return row;
                }
                row.append(
                    titles(track.name, `${track.artist ?? ""}${bpm}`),
                    clipButton(`t:${track.itemId}`, "▶", `Preview ${track.name ?? "this track"}`, () =>
                        `/media/${options.session()}/preview/${encodeURIComponent(track.itemId)}`),
                );
                // Filling an empty mix is anyone's; replacing one is the host's.
                if (!locked && !current.making && (!current.tracks.length || current.youHost)) {
                    row.append(button("✨", "Make a mix from this song", () => {
                        stop();
                        options.send({ type: "songmix", itemId: track.itemId });
                        query.value = "";
                        found = [];
                        draw();
                    }));
                }
                if (inMix) row.append(make("span", "muted", `added by ${inMix.by}`));
                else if (!locked) {
                    row.append(button("Add", `Add ${track.name ?? "this track"}`, () =>
                        options.send({ type: "add", itemId: track.itemId }), ""));
                }
                return row;
            }),
        );

        const minutes = Math.round(current.totalMs / 60_000);
        const count = current.tracks.length === 1 ? "1 track" : `${current.tracks.length} tracks`;
        heading.textContent = `New tape · ${count}${minutes ? ` · ${minutes} min` : ""}`;

        order.replaceChildren();
        if (current.making) order.append(make("p", "muted", "Making a mix…"));
        if (current.canUndo && !locked) {
            order.append(button("Undo", "Bring back the tracks the mix replaced", () => options.send({ type: "undo" })));
        }
        if (!current.tracks.length && !current.making) {
            order.append(make("p", "muted", "Nothing yet. Search above and add the first track."));
        }
        current.tracks.forEach((track, i) => {
            const row = make("div", "row");
            row.append(
                make("span", "muted", String(i + 1)),
                current.missing.includes(track.itemId)
                    ? missingTitles(track.name, "File missing: remove to record")
                    : titles(track.name, track.artist ?? ""),
            );
            row.append(make("span", "who", track.mine ? `${track.by} (you)` : track.by));
            if (!locked) {
                const move = (by: number) => options.send({ type: "move", itemId: track.itemId, by });
                if (i > 0) row.append(button("↑", `Move ${track.name ?? "track"} up`, () => move(-1)));
                if (i < current.tracks.length - 1) {
                    row.append(button("↓", `Move ${track.name ?? "track"} down`, () => move(1)));
                }
                if (track.mine || current.youHost) {
                    row.append(button("✕", `Remove ${track.name ?? "track"}`, () =>
                        options.send({ type: "remove", itemId: track.itemId })));
                }
            }
            order.append(row);

            const join = current.joins[i];
            const next = current.tracks[i + 1];
            if (!join || !next || locked) return;
            const line = make("div", "join");
            const vote = (value: number) =>
                options.send({
                    type: "vote",
                    fromId: track.itemId,
                    toId: next.itemId,
                    vote: join.mine === value ? 0 : value,
                });
            const up = button(`👍 ${join.up}`, "This join works", () => vote(1));
            const down = button(`👎 ${join.down}`, "This join does not work", () => vote(-1));
            up.setAttribute("aria-pressed", String(join.mine === 1));
            down.setAttribute("aria-pressed", String(join.mine === -1));
            line.append(make("span", join.weak ? "warn" : "", join.label || "Working out the join…"));
            if (![track.itemId, next.itemId].some((id) => current.missing.includes(id))) {
                line.append(clipButton(`j:${current.rev}:${i}`, "▶ hear join", "Hear this join", () =>
                    `/media/${options.session()}/join/${i}?rev=${current.rev}`));
            }
            line.append(up, down);
            order.append(line);
        });

        foot.replaceChildren();
        if (current.recording) {
            const bar = make("div", "prog");
            const fill = make("i");
            fill.style.width = `${Math.max(3, current.recording.percent)}%`;
            bar.append(fill);
            foot.append(
                make("p", "", `Recording your tape… ${current.recording.label.toLowerCase()}`),
                bar,
                make("p", "muted", "The mix is locked until this finishes."),
            );
        } else if (current.youHost) {
            const record = button("Record the tape", "Record the tape", () => options.send({ type: "record" }), "");
            record.disabled = current.tracks.length < 2 || current.tracks.some((t) => current.missing.includes(t.itemId));
            foot.append(record, make("p", "muted", "It goes on the shelf for everyone here."));
        } else {
            foot.append(
                make(
                    "p",
                    "muted",
                    current.host
                        ? `${current.host} is host and records the tape when the mix is ready.`
                        : "Waiting for a host to join: only a host can record the tape.",
                ),
            );
        }
    }

    return {
        show(next: MixView) {
            // A join clip belongs to one order of the mix.
            if (playing.startsWith("j:") && next.rev !== mix?.rev) stop();
            mix = next;
            draw();
        },
        notice,
        stop,
    };
}
