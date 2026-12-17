import { useEffect, useRef } from 'react';
import { addToast } from '@heroui/react';
import {
  ALBUM_READY_WATCH_STORAGE_KEY,
  albumReadyToastLabel,
  parseAlbumReadyWatch,
  readyRowsToToast,
  removeAlbumReadyWatch,
  serializeAlbumReadyWatch,
  type AlbumReadyPublicRow,
} from '../../src/request/albumReadyNotify';

const POLL_MS = 15_000;

/**
 * Polls Coming-soon rows and fires a one-shot HeroUI toast for watches the
 * user confirmed at request time. Acks the server so the row can clear.
 */
function AlbumReadyToastWatcher() {
  const toastedIds = useRef(new Set<string>());

  useEffect(() => {
    let cancelled = false;

    const tick = async () => {
      if (cancelled) return;
      let watch = parseAlbumReadyWatch(
        (() => {
          try {
            return window.localStorage.getItem(ALBUM_READY_WATCH_STORAGE_KEY);
          } catch {
            return null;
          }
        })(),
      );
      if (watch.length === 0) return;

      try {
        const res = await fetch('/api/album-requests');
        if (!res.ok || cancelled) return;
        const data = await res.json().catch(() => ({}));
        const rows = Array.isArray(data.requests)
          ? (data.requests as AlbumReadyPublicRow[])
          : [];
        const ready = readyRowsToToast(watch, rows);
        for (const item of ready) {
          if (toastedIds.current.has(item.requestId)) continue;
          toastedIds.current.add(item.requestId);
          const label = albumReadyToastLabel(item.title, item.artist);
          addToast({
            title: 'Album ready in Listen',
            description: label,
            color: 'success',
            timeout: 12_000,
          });
          try {
            await fetch(
              `/api/album-requests/${encodeURIComponent(item.requestId)}/ack-ready`,
              { method: 'POST' },
            );
          } catch {
            /* leave available for next poll / grace */
          }
          watch = removeAlbumReadyWatch(watch, item.requestId);
          try {
            window.localStorage.setItem(
              ALBUM_READY_WATCH_STORAGE_KEY,
              serializeAlbumReadyWatch(watch),
            );
          } catch {
            /* ignore */
          }
        }
      } catch {
        /* shelf watcher is best-effort */
      }
    };

    void tick();
    const timer = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return null;
}

export default AlbumReadyToastWatcher;
