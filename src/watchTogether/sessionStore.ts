import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "fs";
import { dirname } from "path";
import type { PersistedWatchSession } from "./types";

/**
 * Atomic JSON persistence for Watch Together sessions.
 * Path: WATCH_TOGETHER_STORE_PATH or ./data/watch-together.json
 */
export default class WatchTogetherStore {
    constructor(public readonly filePath: string) {}

    static fromEnv(): WatchTogetherStore {
        const filePath = process.env.WATCH_TOGETHER_STORE_PATH || "./data/watch-together.json";
        return new WatchTogetherStore(filePath);
    }

    load(): PersistedWatchSession[] {
        if (!existsSync(this.filePath)) {
            return [];
        }
        try {
            const raw = readFileSync(this.filePath, "utf8");
            const parsed = JSON.parse(raw) as unknown;
            if (!Array.isArray(parsed)) {
                console.error("Watch Together store is not an array; starting empty:", this.filePath);
                return [];
            }
            return parsed as PersistedWatchSession[];
        } catch (err) {
            console.error("Failed to load Watch Together store; starting empty:", err);
            return [];
        }
    }

    save(entries: PersistedWatchSession[]): void {
        const dir = dirname(this.filePath);
        mkdirSync(dir, { recursive: true });
        const tmp = `${this.filePath}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(entries, null, 0), "utf8");
        renameSync(tmp, this.filePath);
    }
}
