import React, { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams, useLocation } from 'react-router-dom';
import { Button } from '@heroui/react';
import Hls from 'hls.js';
import {
  projectPositionSec,
  shouldApplyState,
  type WatchPlayState,
} from '../../src/watchTogether/playState';

type SessionView = {
  id: string;
  title: string;
  status: string;
  mediaKind: string;
  mediaUrl: string | null;
  expiresAt: string;
  playState: WatchPlayState;
  participantCount: number;
};

const SOFT_DRIFT_SEC = 1.5;
const HARD_DRIFT_SEC = 3;

function wsUrlForSession(sessionId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/watch/${encodeURIComponent(sessionId)}`;
}

function WatchTogetherPage() {
  const { sessionId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const isHostRoute = location.pathname.endsWith('/host');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lastRevRef = useRef(0);
  const applyingRef = useRef(false);
  const hostSecretRef = useRef<string | null>(null);
  const clockOffsetRef = useRef(0);

  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<SessionView | null>(null);
  const [role, setRole] = useState<'host' | 'guest'>(isHostRoute ? 'host' : 'guest');
  const [connected, setConnected] = useState(false);

  const tearDownMedia = () => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    setSession((prev) => (prev ? { ...prev, mediaUrl: null, status: 'revoked' } : prev));
  };

  // Capture host secret from query once, then scrub URL.
  useEffect(() => {
    if (!isHostRoute || !sessionId) return;
    const fromQuery = searchParams.get('host');
    const storageKey = `wt_host_${sessionId}`;
    if (fromQuery) {
      hostSecretRef.current = fromQuery;
      try {
        sessionStorage.setItem(storageKey, fromQuery);
      } catch {
        /* ignore */
      }
      const url = new URL(window.location.href);
      url.searchParams.delete('host');
      window.history.replaceState({}, '', url.pathname);
    } else {
      try {
        hostSecretRef.current = sessionStorage.getItem(storageKey);
      } catch {
        hostSecretRef.current = null;
      }
    }
    if (!hostSecretRef.current) {
      setError('Missing host secret. Open the host URL from the create response.');
    }
  }, [isHostRoute, sessionId, searchParams]);

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`/w/${encodeURIComponent(sessionId)}/session`);
        if (res.status === 404 || res.status === 410) {
          tearDownMedia();
          throw new Error('Session not found or expired.');
        }
        if (!res.ok) throw new Error(`Failed to load session (${res.status})`);
        const data: SessionView = await res.json();
        if (!cancelled) setSession(data);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load session');
        }
      }
    };
    load();
    const poll = window.setInterval(load, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(poll);
    };
  }, [sessionId]);

  // Attach media
  useEffect(() => {
    const video = videoRef.current;
    const mediaUrl = session?.mediaUrl;
    if (!video || !mediaUrl) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    video.removeAttribute('src');

    const isHls = /\.m3u8(\?|$)/i.test(mediaUrl) || session?.mediaKind === 'fanout';
    if (isHls && Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true });
      hlsRef.current = hls;
      hls.loadSource(mediaUrl);
      hls.attachMedia(video);
    } else if (isHls && video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = mediaUrl;
    } else {
      video.src = mediaUrl;
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [session?.mediaUrl, session?.mediaKind]);

  const applyRoomState = (playState: WatchPlayState, hard: boolean) => {
    const video = videoRef.current;
    if (!video || !shouldApplyState(lastRevRef.current, playState)) return;
    lastRevRef.current = playState.rev;
    applyingRef.current = true;
    const now = Date.now() + clockOffsetRef.current;
    const target = projectPositionSec(playState, now);
    const drift = Math.abs((video.currentTime || 0) - target);

    const finish = () => {
      applyingRef.current = false;
    };

    const syncPause = () => {
      if (playState.paused) {
        video.pause();
      } else {
        void video.play().catch(() => undefined);
      }
      finish();
    };

    if (hard || drift > HARD_DRIFT_SEC || playState.paused !== video.paused) {
      const onSeeked = () => {
        video.removeEventListener('seeked', onSeeked);
        syncPause();
      };
      video.addEventListener('seeked', onSeeked);
      video.currentTime = target;
      // If already at position, seeked may not fire.
      window.setTimeout(() => {
        video.removeEventListener('seeked', onSeeked);
        syncPause();
      }, 400);
      return;
    }

    if (!playState.paused && drift > SOFT_DRIFT_SEC) {
      video.playbackRate = target > video.currentTime ? 1.08 : 0.92;
      window.setTimeout(() => {
        video.playbackRate = 1;
        finish();
      }, 800);
      syncPause();
      return;
    }

    video.playbackRate = 1;
    syncPause();
  };

  // WebSocket control plane
  useEffect(() => {
    if (!sessionId || error) return;
    if (isHostRoute && !hostSecretRef.current) return;

    let closed = false;
    const ws = new WebSocket(wsUrlForSession(sessionId));
    wsRef.current = ws;

    ws.onopen = () => {
      const hello =
        isHostRoute && hostSecretRef.current
          ? { type: 'hello', role: 'host', hostSecret: hostSecretRef.current }
          : { type: 'hello', role: 'guest' };
      ws.send(JSON.stringify(hello));
      ws.send(JSON.stringify({ type: 'ping', clientMs: Date.now() }));
    };

    ws.onmessage = (ev) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.type === 'hello_ok') {
        setConnected(true);
        setRole(msg.role === 'host' ? 'host' : 'guest');
        if (msg.playState && typeof msg.playState === 'object') {
          applyRoomState(msg.playState as WatchPlayState, true);
        }
        setSession((prev) =>
          prev
            ? {
                ...prev,
                mediaUrl: (msg.mediaUrl as string) || prev.mediaUrl,
                status: (msg.status as string) || prev.status,
                title: (msg.title as string) || prev.title,
                playState: (msg.playState as WatchPlayState) || prev.playState,
                participantCount: (msg.participantCount as number) ?? prev.participantCount,
              }
            : prev,
        );
        return;
      }
      if (msg.type === 'pong' && typeof msg.serverMs === 'number' && typeof msg.clientMs === 'number') {
        const rtt = Date.now() - msg.clientMs;
        clockOffsetRef.current = msg.serverMs + rtt / 2 - Date.now();
        return;
      }
      if (msg.type === 'state' && msg.playState && typeof msg.playState === 'object') {
        applyRoomState(msg.playState as WatchPlayState, msg.reason === 'resync' || msg.reason === 'seek');
        return;
      }
      if (msg.type === 'error') {
        const code = String(msg.code || 'error');
        setError(code);
        if (code === 'REVOKED' || code === 'EXPIRED' || code === 'NOT_FOUND') {
          tearDownMedia();
          ws.close();
        }
      }
    };

    ws.onclose = () => {
      if (!closed) setConnected(false);
    };

    const ping = window.setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping', clientMs: Date.now() }));
      }
    }, 15000);

    return () => {
      closed = true;
      window.clearInterval(ping);
      ws.close();
      wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, isHostRoute, error]);

  const sendHost = (payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || role !== 'host') return;
    if (applyingRef.current) return;
    ws.send(JSON.stringify(payload));
  };

  const onLocalPlay = () => {
    if (role !== 'host') return;
    sendHost({ type: 'play' });
  };
  const onLocalPause = () => {
    if (role !== 'host') return;
    const video = videoRef.current;
    sendHost({ type: 'pause', positionSec: video?.currentTime ?? 0 });
  };
  const onLocalSeeked = () => {
    if (role !== 'host' || applyingRef.current) return;
    const video = videoRef.current;
    if (!video) return;
    sendHost({ type: 'seek', positionSec: video.currentTime });
  };

  const revoke = async () => {
    if (!sessionId || !hostSecretRef.current) return;
    await fetch(`/api/watch-together/${encodeURIComponent(sessionId)}/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostSecret: hostSecretRef.current }),
    });
    setError('Session revoked.');
  };

  return (
    <div className="p-4 sm:p-8 max-w-4xl mx-auto">
      <p className="lounge-eyebrow mb-2">Watch Together</p>
      <h1 className="text-2xl sm:text-3xl font-bold mb-2">{session?.title || 'Loading…'}</h1>
      <p className="text-gray-400 mb-4 text-sm">
        {role === 'host' ? 'Host controls' : 'Guest (view only)'} ·{' '}
        {connected ? 'synced' : 'connecting…'}
        {session?.status === 'preparing' ? ' · preparing seekable HLS…' : ''}
        {session ? ` · ${session.participantCount} watching` : ''}
      </p>

      {error && (
        <div className="text-red-400 mb-4" role="alert">
          {error}
        </div>
      )}

      <video
        ref={videoRef}
        className="w-full aspect-video bg-black rounded mb-4"
        controls={role === 'host'}
        playsInline
        onPlay={onLocalPlay}
        onPause={onLocalPause}
        onSeeked={onLocalSeeked}
      />

      {role === 'host' && (
        <div className="flex flex-wrap gap-2">
          <Button
            color="primary"
            onPress={() => {
              void videoRef.current?.play();
              sendHost({ type: 'play' });
            }}
          >
            Play
          </Button>
          <Button
            variant="bordered"
            onPress={() => {
              videoRef.current?.pause();
              sendHost({ type: 'pause', positionSec: videoRef.current?.currentTime ?? 0 });
            }}
          >
            Pause
          </Button>
          <Button color="secondary" onPress={() => sendHost({ type: 'resync' })}>
            Resync everyone
          </Button>
          <Button color="danger" variant="flat" onPress={() => void revoke()}>
            Revoke session
          </Button>
        </div>
      )}

      {role === 'guest' && (
        <p className="text-gray-500 text-sm">
          Playback follows the host. Local scrubbing is overridden on the next host update or Resync.
        </p>
      )}
    </div>
  );
}

export default WatchTogetherPage;
