#!/usr/bin/env python3
"""
LAN analyser for DJ joins. Bind on a host with madmom installed, not the public proxy.

Beats and downbeats come from madmom's DBNDownBeatTrackingProcessor (RNN + DBN),
key and per-beat loudness from librosa. The bake needs a beat grid accurate to a
few milliseconds; an in-house autocorrelation search read two tracks 2.1 BPM
apart as identical, which flams the whole transition.

madmom reports beats on a 10 ms grid because its DBN runs at 100 fps, so the raw
intervals alternate around the true period. Callers fit a line to the beat times
to recover it; this service returns the raw grid and leaves that to them.

    pip install --no-build-isolation git+https://github.com/CPJKU/madmom.git
    pip install librosa soundfile

Env:
    DJ_ANALYZE_HOST     bind address            (default 0.0.0.0)
    DJ_ANALYZE_PORT     bind port               (default 8768)
    DJ_ANALYZE_TOKEN    shared bearer token
    DJ_ANALYZE_CACHE    cache directory         (default /tmp/dj-analyze-cache)
"""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
import warnings
from email.parser import BytesParser
from email.policy import default
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

warnings.filterwarnings("ignore")

import numpy as np
import librosa
from madmom.features.downbeats import RNNDownBeatProcessor, DBNDownBeatTrackingProcessor


def env(name: str, fallback: str = "") -> str:
    return (os.environ.get(name) or fallback).strip()


HOST = env("DJ_ANALYZE_HOST", "0.0.0.0")
# 8766 belongs to the lumibake visual baker; keeping them apart means both can
# run on one host.
PORT = int(env("DJ_ANALYZE_PORT", "8768") or "8768")
TOKEN = env("DJ_ANALYZE_TOKEN")
CACHE = Path(env("DJ_ANALYZE_CACHE", "/tmp/dj-analyze-cache"))
BEATS_PER_BAR = 4

# Krumhansl-Schmuckler profiles, the standard key templates.
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
PITCHES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

_rnn: RNNDownBeatProcessor | None = None
_dbn: DBNDownBeatTrackingProcessor | None = None


def processors():
    global _rnn, _dbn
    if _rnn is None:
        _rnn = RNNDownBeatProcessor()
        _dbn = DBNDownBeatTrackingProcessor(beats_per_bar=[BEATS_PER_BAR], fps=100)
    return _rnn, _dbn


def estimate_key(y: np.ndarray, sr: int) -> str:
    chroma = librosa.feature.chroma_stft(y=y, sr=sr).mean(axis=1)
    best = max(
        (float(np.corrcoef(np.roll(chroma, -shift), profile)[0, 1]), f"{PITCHES[shift]} {name}")
        for shift in range(12)
        for profile, name in ((MAJOR, "major"), (MINOR, "minor"))
    )
    return best[1]


def analyse(path: Path) -> dict:
    rnn, dbn = processors()
    tracked = dbn(rnn(str(path)))
    if tracked.size == 0:
        raise ValueError("no beats found")
    beats = tracked[:, 0]
    bar_pos = tracked[:, 1].astype(int)

    y, sr = librosa.load(str(path), sr=22050, mono=True)
    rms = librosa.feature.rms(y=y, hop_length=512)[0]
    frames = np.clip(librosa.time_to_frames(beats, sr=sr, hop_length=512), 0, len(rms) - 1)
    per_beat = rms[frames]
    reference = float(np.quantile(per_beat, 0.75)) or 1.0

    return {
        "beats": [round(float(t), 4) for t in beats],
        "barPositions": [int(p) for p in bar_pos],
        "beatsPerBar": BEATS_PER_BAR,
        # Reported for reference only; a 10 ms grid makes the median too coarse
        # to tell two close tempos apart, so callers fit the beat times instead.
        "medianBpm": round(60.0 / float(np.median(np.diff(beats))), 3) if len(beats) > 1 else None,
        "key": estimate_key(y, sr),
        "beatLoudness": [round(float(v / reference), 4) for v in per_beat],
        "durationSec": round(len(y) / sr, 3),
        "analyzer": "madmom-dbn-downbeat+librosa",
    }


def cached_analyse(data: bytes, suffix: str) -> dict:
    CACHE.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(data).hexdigest()[:32]
    cache_file = CACHE / f"{digest}.json"
    if cache_file.exists():
        payload = json.loads(cache_file.read_text())
        payload["cached"] = True
        return payload
    with tempfile.NamedTemporaryFile(suffix=suffix or ".wav", delete=False) as handle:
        handle.write(data)
        temp_path = Path(handle.name)
    try:
        payload = analyse(temp_path)
    finally:
        temp_path.unlink(missing_ok=True)
    cache_file.write_text(json.dumps(payload))
    payload["cached"] = False
    return payload


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args) -> None:
        print("%s - %s" % (self.address_string(), fmt % args), flush=True)

    def _unauthorized(self) -> bool:
        if not TOKEN:
            return False
        if self.headers.get("Authorization", "") == f"Bearer {TOKEN}":
            return False
        self.send_response(401)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(b"unauthorized")
        return True

    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        if self.path.rstrip("/") == "/healthz":
            self._json(200, {"ok": True, "analyzer": "madmom-dbn-downbeat+librosa"})
            return
        self.send_response(404)
        self.end_headers()

    def do_POST(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        if self.path.rstrip("/") != "/analyze":
            self.send_response(404)
            self.end_headers()
            return
        if self._unauthorized():
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            self._json(400, {"error": "empty body"})
            return
        raw = self.rfile.read(length)
        content_type = self.headers.get("Content-Type", "")
        audio = raw
        suffix = ".wav"
        if content_type.startswith("multipart/"):
            message = BytesParser(policy=default).parsebytes(
                b"Content-Type: " + content_type.encode() + b"\r\n\r\n" + raw
            )
            audio = b""
            for part in message.iter_parts():
                if part.get_param("name", header="content-disposition") == "audio":
                    audio = part.get_payload(decode=True) or b""
                    filename = part.get_filename() or ""
                    suffix = os.path.splitext(filename)[1] or ".wav"
                    break
            if not audio:
                self._json(400, {"error": "missing audio part"})
                return
        try:
            self._json(200, cached_analyse(audio, suffix))
        except Exception as exc:  # surface the reason; the caller degrades gracefully
            print(f"analyse failed: {exc}", flush=True)
            self._json(500, {"error": str(exc)})


def main() -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    processors()  # load the models before accepting traffic
    print(f"dj-analyze listening on {HOST}:{PORT} cache={CACHE}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
