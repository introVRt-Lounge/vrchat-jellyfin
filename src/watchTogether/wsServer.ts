import type { Server as HttpServer, IncomingMessage } from "http";
import { WebSocketServer, WebSocket } from "ws";
import WatchTogetherManager, { WATCH_TOGETHER_ROOM_CAP } from "./sessionManager";
import type { HostCommand } from "./playState";

type ClientRole = "host" | "guest";

type ClientMeta = {
    sessionId: string;
    role: ClientRole;
    hostSecret?: string;
    admitted: boolean;
};

function parseSessionId(url: string | undefined): string | null {
    if (!url) return null;
    try {
        const u = new URL(url, "http://localhost");
        const m = u.pathname.match(/^\/ws\/watch\/([^/]+)\/?$/);
        return m ? decodeURIComponent(m[1]) : null;
    } catch {
        return null;
    }
}

function send(ws: WebSocket, payload: unknown) {
    if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
    }
}

function isHostCommand(raw: unknown): raw is HostCommand & { type: string } {
    if (!raw || typeof raw !== "object") return false;
    const t = (raw as { type?: string }).type;
    return t === "play" || t === "pause" || t === "seek" || t === "resync";
}

/**
 * Attach Watch Together control-plane WebSockets to an existing HTTP server.
 * Path: /ws/watch/:sessionId
 */
export function attachWatchTogetherWs(server: HttpServer): WebSocketServer {
    const wss = new WebSocketServer({ noServer: true });
    const meta = new WeakMap<WebSocket, ClientMeta>();
    const rooms = new Map<string, Set<WebSocket>>();

    function roomOf(sessionId: string): Set<WebSocket> {
        let set = rooms.get(sessionId);
        if (!set) {
            set = new Set();
            rooms.set(sessionId, set);
        }
        return set;
    }

    function admittedCount(sessionId: string): number {
        let n = 0;
        for (const client of roomOf(sessionId)) {
            if (meta.get(client)?.admitted) n++;
        }
        return n;
    }

    function refreshParticipantCount(sessionId: string) {
        const count = admittedCount(sessionId);
        WatchTogetherManager.setParticipantCount(sessionId, count);
        return count;
    }

    function broadcast(sessionId: string, payload: unknown) {
        for (const client of roomOf(sessionId)) {
            send(client, payload);
        }
    }

    function dropClient(ws: WebSocket) {
        const info = meta.get(ws);
        if (!info) return;
        roomOf(info.sessionId).delete(ws);
        refreshParticipantCount(info.sessionId);
        meta.delete(ws);
    }

    function endRoom(sessionId: string, reason: "revoked" | "expired") {
        const code = reason === "revoked" ? "REVOKED" : "EXPIRED";
        for (const client of [...roomOf(sessionId)]) {
            send(client, { type: "error", code });
            try {
                client.close(4000, code);
            } catch {
                /* ignore */
            }
            dropClient(client);
        }
        rooms.delete(sessionId);
        WatchTogetherManager.setParticipantCount(sessionId, 0);
    }

    WatchTogetherManager.onSessionEnded((sessionId, reason) => {
        endRoom(sessionId, reason);
    });

    WatchTogetherManager.onMediaReady((sessionId, mediaUrl) => {
        const session = WatchTogetherManager.getSession(sessionId);
        if (!session) return;
        const view = WatchTogetherManager.publicView(session);
        broadcast(sessionId, {
            type: "media_ready",
            mediaUrl,
            status: view.status,
            prepare: view.prepare,
            joinReady: view.joinReady,
            joinPath: view.joinPath,
        });
    });

    server.on("upgrade", (req, socket, head) => {
        if (!req.url?.startsWith("/ws/watch/")) {
            return;
        }
        const sessionId = parseSessionId(req.url);
        if (!sessionId) {
            socket.destroy();
            return;
        }

        const session = WatchTogetherManager.getSession(sessionId);
        if (!session) {
            socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }
        const status = WatchTogetherManager.statusOf(session);
        if (status === "revoked" || status === "expired") {
            socket.write("HTTP/1.1 410 Gone\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }
        if (admittedCount(sessionId) >= WATCH_TOGETHER_ROOM_CAP) {
            socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
            wss.emit("connection", ws, req, sessionId);
        });
    });

    wss.on("connection", (ws: WebSocket, _req: IncomingMessage, sessionId: string) => {
        roomOf(sessionId).add(ws);
        meta.set(ws, { sessionId, role: "guest", admitted: false });

        // Drop connections that never hello (anti room-fill).
        const helloTimer = setTimeout(() => {
            const info = meta.get(ws);
            if (info && !info.admitted) {
                send(ws, { type: "error", code: "SAY_HELLO" });
                ws.close();
                dropClient(ws);
            }
        }, 10_000);
        helloTimer.unref?.();

        ws.on("message", (data) => {
            let msg: Record<string, unknown>;
            try {
                msg = JSON.parse(String(data));
            } catch {
                send(ws, { type: "error", code: "BAD_JSON" });
                return;
            }

            const type = msg.type;
            if (type === "hello") {
                const role = msg.role === "host" ? "host" : "guest";
                const hostSecret = typeof msg.hostSecret === "string" ? msg.hostSecret : undefined;
                const session = WatchTogetherManager.getSession(sessionId);
                if (!session) {
                    send(ws, { type: "error", code: "NOT_FOUND" });
                    ws.close();
                    return;
                }
                const status = WatchTogetherManager.statusOf(session);
                if (status === "revoked" || status === "expired") {
                    send(ws, { type: "error", code: status === "revoked" ? "REVOKED" : "EXPIRED" });
                    ws.close();
                    return;
                }
                if (admittedCount(sessionId) >= WATCH_TOGETHER_ROOM_CAP) {
                    send(ws, { type: "error", code: "ROOM_FULL" });
                    ws.close();
                    return;
                }
                if (role === "host") {
                    if (!WatchTogetherManager.verifyHostSecret(session, hostSecret)) {
                        send(ws, { type: "error", code: "NOT_HOST" });
                        ws.close();
                        return;
                    }
                    meta.set(ws, { sessionId, role: "host", hostSecret, admitted: true });
                } else {
                    meta.set(ws, { sessionId, role: "guest", admitted: true });
                }
                clearTimeout(helloTimer);
                const view = WatchTogetherManager.publicView(session);
                send(ws, {
                    type: "hello_ok",
                    playState: view.playState,
                    mediaUrl: view.mediaUrl,
                    mediaKind: view.mediaKind,
                    title: view.title,
                    status: view.status,
                    expiresAt: view.expiresAt,
                    participantCount: refreshParticipantCount(sessionId),
                    prepare: view.prepare,
                    joinReady: view.joinReady,
                    joinPath: view.joinPath,
                    role,
                });
                return;
            }

            const info = meta.get(ws);
            if (!info?.admitted) {
                send(ws, { type: "error", code: "SAY_HELLO" });
                return;
            }

            if (type === "ping") {
                send(ws, { type: "pong", serverMs: Date.now(), clientMs: msg.clientMs });
                return;
            }

            if (isHostCommand(msg)) {
                if (info.role !== "host" || !info.hostSecret) {
                    send(ws, { type: "error", code: "NOT_HOST" });
                    return;
                }
                const result = WatchTogetherManager.applyHostCommand(
                    sessionId,
                    info.hostSecret,
                    msg,
                );
                if (!result.ok) {
                    send(ws, { type: "error", code: result.error });
                    if (result.error === "REVOKED" || result.error === "EXPIRED") {
                        endRoom(sessionId, result.error === "REVOKED" ? "revoked" : "expired");
                    }
                    return;
                }
                broadcast(sessionId, {
                    type: "state",
                    playState: result.playState,
                    reason: msg.type,
                    targetServerMs: Date.now(),
                });
                return;
            }

            send(ws, { type: "error", code: "UNKNOWN_TYPE" });
        });

        ws.on("close", () => {
            clearTimeout(helloTimer);
            dropClient(ws);
        });
        ws.on("error", () => {
            clearTimeout(helloTimer);
            dropClient(ws);
        });
    });

    return wss;
}

/** Test helper: parse /ws/watch path. */
export function watchTogetherWsPathSessionId(url: string): string | null {
    return parseSessionId(url);
}
