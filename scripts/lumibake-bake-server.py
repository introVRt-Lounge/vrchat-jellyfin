#!/usr/bin/env python3
"""LAN baker for Listen visual bakes. Bind on the GPU host, not the public proxy."""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from email.parser import BytesParser
from email.policy import default
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def env(name: str, default: str = "") -> str:
    return (os.environ.get(name) or default).strip()


HOST = env("LUMIBAKE_BAKE_HOST", "0.0.0.0")
PORT = int(env("LUMIBAKE_BAKE_PORT", "8765") or "8765")
TOKEN = env("LUMIBAKE_BAKE_TOKEN")
BIN = env("LUMIBAKE_BIN", "/home/heavygee/coding/lumibake/bin/lumibake")
WORKDIR = Path(env("LUMIBAKE_BAKE_WORKDIR", "/tmp/lumibake-listen"))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args) -> None:
        print("%s - %s" % (self.address_string(), fmt % args), flush=True)

    def _unauthorized(self) -> bool:
        got = self.headers.get("Authorization", "")
        if got == f"Bearer {TOKEN}":
            return False
        self.send_response(401)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(b"unauthorized")
        return True

    def do_GET(self) -> None:
        if self.path.rstrip("/") != "/healthz":
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(b"ok")

    def do_POST(self) -> None:
        if self.path.rstrip("/") != "/bake":
            self.send_error(404)
            return
        if self._unauthorized():
            return
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0 or length > 1_500_000_000:
            self.send_error(400, "bad content length")
            return
        body = self.rfile.read(length)
        ctype = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in ctype:
            self.send_error(415, "multipart required")
            return
        WORKDIR.mkdir(parents=True, exist_ok=True)
        job = Path(tempfile.mkdtemp(prefix="bake-", dir=WORKDIR))
        try:
            audio, playlist, art_files = parse_multipart(ctype, body)
            if not audio:
                self.send_error(400, "audio required")
                return
            wav = job / "mix.wav"
            txt = job / "playlist.txt"
            out = job / "out.mp4"
            wav.write_bytes(audio)
            txt.write_bytes(playlist or b"")
            stored = set()
            for name, payload in art_files:
                dest_name = Path(name.replace("\\", "/")).name
                if dest_name in {"", ".", "..", "mix.wav", "playlist.txt", "out.mp4"}:
                    continue
                dest = job / dest_name
                dest.write_bytes(payload)
                stored.add(dest_name)
            if playlist:
                txt.write_text(confine_playlist(playlist.decode("utf-8", "replace"), job, stored), encoding="utf-8")
            cmd = [BIN, str(wav), str(out), "1280", "720"]
            if playlist:
                cmd.append(str(txt))
            proc = subprocess.run(cmd, capture_output=True, text=True)
            if proc.returncode != 0 or not out.is_file() or out.stat().st_size < 32:
                detail = (proc.stderr or proc.stdout or "lumibake failed")[-800:]
                payload = detail.encode("utf-8", "replace")
                self.send_response(500)
                self.send_header("Content-Type", "text/plain")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            data = out.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        finally:
            shutil.rmtree(job, ignore_errors=True)


def confine_playlist(text: str, job: Path, stored: set[str]) -> str:
    lines = []
    for raw in text.splitlines():
        parts = raw.split("|")
        if len(parts) >= 5:
            name = Path(parts[4].strip().replace("\\", "/")).name
            if name in stored and (job / name).is_file():
                parts = parts[:4] + [str(job / name)]
            else:
                parts = parts[:4]
        lines.append("|".join(parts))
    return ("\n".join(lines) + "\n") if lines else ""


def parse_multipart(content_type: str, body: bytes) -> tuple[bytes, bytes, list[tuple[str, bytes]]]:
    message = BytesParser(policy=default).parsebytes(
        b"Content-Type: " + content_type.encode("utf-8") + b"\r\n\r\n" + body
    )
    audio = b""
    playlist = b""
    art_files: list[tuple[str, bytes]] = []
    if not message.is_multipart():
        return audio, playlist, art_files
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        payload = part.get_payload(decode=True) or b""
        if name == "audio":
            audio = payload
        elif name == "playlist":
            playlist = payload
        elif name == "art":
            filename = part.get_filename() or ""
            if filename:
                art_files.append((filename, payload))
    return audio, playlist, art_files


def main() -> None:
    if not TOKEN:
        raise SystemExit("LUMIBAKE_BAKE_TOKEN is required")
    if not Path(BIN).exists():
        raise SystemExit(f"lumibake binary missing: {BIN}")
    httpd = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"lumibake bake server on {HOST}:{PORT} bin={BIN}", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
