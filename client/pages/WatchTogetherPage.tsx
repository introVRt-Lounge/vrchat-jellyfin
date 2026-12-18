import React, { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams, useLocation } from 'react-router-dom';
import { Button } from '@heroui/react';
import Hls from 'hls.js';
import WatchPreparePie, {
  type PreparePieModel,
} from '../components/WatchPreparePie';
import { useSiteConfig } from '../SiteConfigContext';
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
  joinReady?: boolean;
  joinPath?: string | null;
  prepare?: PreparePieModel;
};

/** Guest soft-rate correction band (OpenWatchParty-style). Host never uses these. */
const SOFT_DRIFT_SEC = 1.5;
const HARD_DRIFT_SEC = 3;
const HOST_SEEK_DEBOUNCE_MS = 400;
const HOST_SEEK_MIN_DELTA_SEC = 0.35;

function wsUrlForSession(sessionId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/watch/${encodeURIComponent(sessionId)}`;
}

function WatchTogetherPage() {
  const site = useSiteConfig();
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
  const roleRef = useRef<'host' | 'guest'>(isHostRoute ? 'host' : 'guest');
  /** True only while the user is interacting with the timeline / controls. */
  const userGestureSeekRef = useRef(false);
  const lastHostSeekSentRef = useRef<{ at: number; positionSec: number }>({
    at: 0,
    positionSec: -1,
  });
  const seekDebounceRef = useRef<number | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<SessionView | null>(null);
  const [role, setRole] = useState<'host' | 'guest'>(isHostRoute ? 'host' : 'guest');
  const [connected, setConnected] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [joinCopied, setJoinCopied] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [mediaAttached, setMediaAttached] = useState(false);
  const playerShellRef = useRef<HTMLDivElement | null>(null);
  const lastPlayStateRef = useRef<WatchPlayState | null>(null);

  useEffect(() => {
    roleRef.current = role;
  }, [role]);

  useEffect(() => {
    if (session?.playState) lastPlayStateRef.current = session.playState;
  }, [session?.playState]);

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

  /** Paint a decoded frame while paused (otherwise guests stare at pure black). */
  const paintPausedFrame = async (video: HTMLVideoElement) => {
    try {
      video.muted = true;
      await video.play();
      video.pause();
      if (roleRef.current === 'guest') video.muted = false;
    } catch {
      /* autoplay policy — overlay handles gesture */
    }
  };

  const applyGuestPlayStateWhenReady = (playState: WatchPlayState, hard: boolean) => {
    lastPlayStateRef.current = playState;
    const video = videoRef.current;
    if (!video) return;
    // Wait until we have media; hello_ok often arrives before HLS attaches.
    if (video.readyState < 1 && !hlsRef.current) return;
    applyGuestRoomState(playState, hard);
    if (playState.paused) {
      void paintPausedFrame(video);
    } else {
      void video.play().then(
        () => setNeedsGesture(false),
        () => setNeedsGesture(true),
      );
    }
  };

  // Attach media
  useEffect(() => {
    const video = videoRef.current;
    const mediaUrl = session?.mediaUrl;
    if (!video || !mediaUrl) return;

    setMediaAttached(false);
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    video.removeAttribute('src');

    let readyFired = false;
    let readyFallbackTimer: number | undefined;
    const onReady = () => {
      if (readyFired) return;
      readyFired = true;
      if (readyFallbackTimer !== undefined) window.clearTimeout(readyFallbackTimer);
      setMediaAttached(true);
      const ps = lastPlayStateRef.current;
      if (roleRef.current === 'guest' && ps) {
        applyGuestPlayStateWhenReady(ps, true);
      } else if (ps?.paused !== false) {
        void paintPausedFrame(video);
      }
    };

    const isHls = /\.m3u8(\?|$)/i.test(mediaUrl) || session?.mediaKind === 'fanout';
    if (isHls && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        capLevelToPlayerSize: true,
        capLevelOnFPSDrop: true,
        startLevel: -1,
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        backBufferLength: 30,
      });
      hlsRef.current = hls;
      // FRAG_BUFFERED = first media in MSE; MANIFEST_PARSED alone is too early to paint.
      hls.once(Hls.Events.FRAG_BUFFERED, onReady);
      hls.once(Hls.Events.MANIFEST_PARSED, () => {
        // Fallback if FRAG_BUFFERED is delayed (slow network) - still show waiting UI.
        readyFallbackTimer = window.setTimeout(() => {
          if (!readyFired) onReady();
        }, 2500);
      });
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (data?.fatal) {
          setError(`Playback error: ${data.type}/${data.details}`);
        }
      });
      hls.loadSource(mediaUrl);
      hls.attachMedia(video);
      video.addEventListener('loadeddata', onReady, { once: true });
    } else if (isHls && video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = mediaUrl;
      video.addEventListener('loadeddata', onReady, { once: true });
    } else {
      video.src = mediaUrl;
      video.addEventListener('loadeddata', onReady, { once: true });
    }

    return () => {
      if (readyFallbackTimer !== undefined) window.clearTimeout(readyFallbackTimer);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.mediaUrl, session?.mediaKind]);

  /**
   * Guest-only: pull local playback toward server-canonical state.
   * Host must never do this — applying own broadcasts causes seek storms (~2fps).
   * Matches OpenWatchParty: syncLoop is non-hosts only.
   */
  const applyGuestRoomState = (playState: WatchPlayState, hard: boolean) => {
    if (roleRef.current === 'host') {
      // Still advance rev so we ignore stale echoes later.
      if (playState.rev > lastRevRef.current) lastRevRef.current = playState.rev;
      return;
    }
    const video = videoRef.current;
    if (!video || !shouldApplyState(lastRevRef.current, playState)) return;
    lastRevRef.current = playState.rev;
    applyingRef.current = true;
    const now = Date.now() + clockOffsetRef.current;
    const target = projectPositionSec(playState, now);
    const drift = Math.abs((video.currentTime || 0) - target);

    const finish = () => {
      window.setTimeout(() => {
        applyingRef.current = false;
      }, 500);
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
      window.setTimeout(() => {
        video.removeEventListener('seeked', onSeeked);
        syncPause();
      }, 800);
      return;
    }

    if (!playState.paused && drift > SOFT_DRIFT_SEC) {
      video.playbackRate = target > video.currentTime ? 1.08 : 0.92;
      window.setTimeout(() => {
        video.playbackRate = 1;
        finish();
      }, 800);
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
        const nextRole = msg.role === 'host' ? 'host' : 'guest';
        setRole(nextRole);
        roleRef.current = nextRole;
        if (msg.playState && typeof msg.playState === 'object') {
          const ps = msg.playState as WatchPlayState;
          lastPlayStateRef.current = ps;
          lastRevRef.current = ps.rev;
          // Guests hard-snap once on join; host is the authority — do not seek self.
          if (nextRole === 'guest') {
            applyGuestPlayStateWhenReady(ps, true);
          }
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
                prepare: (msg.prepare as PreparePieModel) || prev.prepare,
                joinReady:
                  typeof msg.joinReady === 'boolean' ? msg.joinReady : prev.joinReady,
                joinPath:
                  msg.joinPath === null || typeof msg.joinPath === 'string'
                    ? (msg.joinPath as string | null)
                    : prev.joinPath,
              }
            : prev,
        );
        return;
      }
      if (msg.type === 'media_ready') {
        setSession((prev) =>
          prev
            ? {
                ...prev,
                mediaUrl: (msg.mediaUrl as string) || prev.mediaUrl,
                status: (msg.status as string) || 'ready',
                prepare: (msg.prepare as PreparePieModel) || prev.prepare,
                joinReady:
                  typeof msg.joinReady === 'boolean' ? msg.joinReady : true,
                joinPath:
                  msg.joinPath === null || typeof msg.joinPath === 'string'
                    ? (msg.joinPath as string | null)
                    : prev.joinPath,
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
        const ps = msg.playState as WatchPlayState;
        lastPlayStateRef.current = ps;
        if (roleRef.current === 'guest') {
          applyGuestPlayStateWhenReady(
            ps,
            msg.reason === 'resync' || msg.reason === 'seek',
          );
        }
        setSession((prev) =>
          prev ? { ...prev, playState: ps } : prev,
        );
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
      if (seekDebounceRef.current != null) window.clearTimeout(seekDebounceRef.current);
      ws.close();
      wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, isHostRoute, error]);

  const sendHost = (payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || roleRef.current !== 'host') return;
    if (applyingRef.current) return;
    ws.send(JSON.stringify(payload));
  };

  const onLocalSeeking = () => {
    // Host never applies room seeks, so applyingRef stays false for host.
    // Mark intent so seeked can broadcast; guests ignore.
    if (roleRef.current !== 'host' || applyingRef.current) return;
    userGestureSeekRef.current = true;
  };

  const onLocalPlay = () => {
    if (roleRef.current !== 'host' || applyingRef.current) return;
    sendHost({ type: 'play' });
  };
  const onLocalPause = () => {
    if (roleRef.current !== 'host' || applyingRef.current) return;
    const video = videoRef.current;
    sendHost({ type: 'pause', positionSec: video?.currentTime ?? 0 });
  };
  const onLocalSeeked = () => {
    if (roleRef.current !== 'host' || applyingRef.current) return;
    const video = videoRef.current;
    if (!video) return;
    // Require a preceding seeking event + debounce so HLS buffer noise is filtered.
    if (!userGestureSeekRef.current) return;
    userGestureSeekRef.current = false;
    const positionSec = video.currentTime;
    const last = lastHostSeekSentRef.current;
    const now = Date.now();
    if (
      now - last.at < HOST_SEEK_DEBOUNCE_MS &&
      Math.abs(positionSec - last.positionSec) < HOST_SEEK_MIN_DELTA_SEC
    ) {
      return;
    }
    if (seekDebounceRef.current != null) window.clearTimeout(seekDebounceRef.current);
    seekDebounceRef.current = window.setTimeout(() => {
      lastHostSeekSentRef.current = { at: Date.now(), positionSec };
      sendHost({ type: 'seek', positionSec });
    }, HOST_SEEK_DEBOUNCE_MS);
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

  const mediaReady = Boolean(session?.mediaUrl);
  const bakeFailed = session?.prepare?.stage === 'failed';
  const showPrepare = !mediaReady;
  const prepareModel: PreparePieModel = session?.prepare || {
    stage: 'idle',
    percent: 4,
    label: 'Starting…',
  };
  const finishing =
    mediaReady &&
    prepareModel.stage === 'playable' &&
    prepareModel.percent < 100;
  const hostPaused = session?.playState?.paused !== false;
  const showWaitingForHost =
    role === 'guest' && mediaReady && mediaAttached && hostPaused && !needsGesture;

  const togglePlayPause = () => {
    const video = videoRef.current;
    if (!video || !mediaReady) return;
    if (video.paused) {
      void video.play();
      sendHost({ type: 'play' });
    } else {
      video.pause();
      sendHost({ type: 'pause', positionSec: video.currentTime });
    }
  };

  const goFullscreen = async () => {
    const shell = playerShellRef.current;
    if (!shell) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await shell.requestFullscreen();
      }
    } catch {
      /* ignore */
    }
  };

  const copyJoinLink = async () => {
    if (!session?.joinPath) return;
    const url = `${window.location.origin}${session.joinPath}`;
    if (!navigator.clipboard) return;
    await navigator.clipboard.writeText(url);
    setJoinCopied(true);
    window.setTimeout(() => setJoinCopied(false), 2500);
  };

  return (
    <div className="p-4 sm:p-8 max-w-4xl mx-auto">
      <p className="lounge-eyebrow mb-2">{site.playTogetherLabel}</p>
      <h1 className="text-2xl sm:text-3xl font-bold mb-2">{session?.title || 'Loading…'}</h1>
      <p className="text-gray-400 mb-4 text-sm">
        {role === 'host' ? 'Host controls' : 'Guest (view only)'} ·{' '}
        {connected ? 'synced' : 'connecting…'}
        {bakeFailed
          ? ' · bake failed'
          : showPrepare
            ? ` · ${prepareModel.label}`
            : ''}
        {finishing ? ' · finishing encode…' : ''}
        {session ? ` · ${session.participantCount} watching` : ''}
      </p>

      {error && error !== prepareModel.error && error !== prepareModel.label && (
        <div className="text-red-400 mb-4" role="alert">
          {error}
        </div>
      )}

      <div
        ref={playerShellRef}
        className="relative mb-4 aspect-video w-full overflow-hidden rounded bg-black"
      >
        {showPrepare && (
          <WatchPreparePie prepare={prepareModel} title={session?.title} />
        )}
        <video
          ref={videoRef}
          className={`h-full w-full bg-black ${showPrepare ? 'invisible' : ''}`}
          controls={mediaReady && !bakeFailed}
          playsInline
          onPlay={() => {
            setPlaying(true);
            onLocalPlay();
          }}
          onPause={() => {
            setPlaying(false);
            onLocalPause();
          }}
          onSeeking={onLocalSeeking}
          onSeeked={onLocalSeeked}
        />
        {showWaitingForHost && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/45 px-6 text-center">
            <p className="max-w-md text-base font-medium text-white drop-shadow">
              Waiting for the host to press Play…
            </p>
          </div>
        )}
        {needsGesture && role === 'guest' && mediaReady && (
          <button
            type="button"
            className="absolute inset-0 z-20 flex items-center justify-center bg-black/60 px-6 text-center"
            onClick={() => {
              const video = videoRef.current;
              const ps = lastPlayStateRef.current;
              if (!video) return;
              void video.play().then(
                () => {
                  setNeedsGesture(false);
                  if (ps) applyGuestPlayStateWhenReady(ps, true);
                },
                () => undefined,
              );
            }}
          >
            <span className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white">
              Tap to sync playback
            </span>
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {role === 'host' && (
          <>
            <Button
              color="primary"
              isDisabled={!mediaReady || bakeFailed}
              onPress={togglePlayPause}
            >
              {playing ? 'Pause' : 'Play'}
            </Button>
            <Button
              color="secondary"
              isDisabled={!mediaReady || bakeFailed}
              onPress={() => sendHost({ type: 'resync' })}
            >
              Resync everyone
            </Button>
            <Button color="danger" variant="flat" onPress={() => void revoke()}>
              Revoke session
            </Button>
          </>
        )}
        <Button
          variant="bordered"
          isDisabled={showPrepare || bakeFailed}
          onPress={() => void goFullscreen()}
        >
          Full screen
        </Button>
      </div>

      {bakeFailed && role === 'host' && (
        <p className="mt-3 text-sm text-amber-200/90">
          Encode workers could not reach Jellyfin for a fresh bake. Revoke this
          room and Start Watch Together again - we will reuse a finished bake for
          this title when one exists.
        </p>
      )}

      {role === 'host' && session?.joinReady && session.joinPath && (
        <div className="mt-4 space-y-2 rounded-lg border border-emerald-800/50 bg-emerald-950/20 p-3 text-sm">
          <p className="font-medium text-emerald-200">Guest link ready</p>
          <p className="text-xs text-gray-400">
            Share only now that the stream is playable. Guests can watch while the
            full bake finishes.
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              className="min-w-0 flex-1 rounded bg-gray-900 border border-gray-600 px-2 py-1 font-mono text-xs"
              readOnly
              value={`${window.location.origin}${session.joinPath}`}
              onClick={(e) => (e.target as HTMLInputElement).select()}
            />
            <Button size="sm" variant="flat" onPress={() => void copyJoinLink()}>
              {joinCopied ? 'Copied' : 'Copy join link'}
            </Button>
          </div>
        </div>
      )}

      {role === 'guest' && showPrepare && (
        <p className="text-gray-500 text-sm">
          Waiting for the host bake to become playable…
        </p>
      )}

      {role === 'guest' && mediaReady && (
        <p className="text-gray-500 text-sm">
          {hostPaused
            ? 'Media is loaded. Playback starts when the host presses Play.'
            : 'Playback follows the host. Local scrubbing is overridden on the next host update or Resync.'}
        </p>
      )}

      {role === 'host' && mediaReady && hostPaused && (
        <p className="mt-2 text-sm text-amber-200/90">
          Guests are waiting - press Play to start the room.
        </p>
      )}
    </div>
  );
}

export default WatchTogetherPage;
