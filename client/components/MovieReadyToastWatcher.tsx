import { useEffect, useRef } from 'react';
import { addToast } from '@heroui/react';
import {
  MOVIE_READY_WATCH_STORAGE_KEY,
  movieReadyRowsToToast,
  movieReadyToastLabel,
  parseMovieReadyWatch,
  removeMovieReadyWatch,
  serializeMovieReadyWatch,
  type MovieReadyPublicRow,
} from '../../src/request/movieReadyNotify';

const POLL_MS = 15_000;

/**
 * Polls pending movie requests and fires a one-shot HeroUI toast for watches
 * confirmed at request time. Discord ready ping is separate (server poller).
 */
function MovieReadyToastWatcher() {
  const toastedIds = useRef(new Set<string>());

  useEffect(() => {
    let cancelled = false;

    const tick = async () => {
      if (cancelled) return;
      let watch = parseMovieReadyWatch(
        (() => {
          try {
            return window.localStorage.getItem(MOVIE_READY_WATCH_STORAGE_KEY);
          } catch {
            return null;
          }
        })(),
      );
      if (watch.length === 0) return;

      try {
        const res = await fetch('/api/movie-requests');
        if (!res.ok || cancelled) return;
        const data = await res.json().catch(() => ({}));
        const rows = Array.isArray(data.requests)
          ? (data.requests as MovieReadyPublicRow[])
          : [];
        const ready = movieReadyRowsToToast(watch, rows);
        for (const item of ready) {
          if (toastedIds.current.has(item.requestId)) continue;
          toastedIds.current.add(item.requestId);
          addToast({
            title: 'Movie ready in the library',
            description: movieReadyToastLabel(item.title, item.year),
            color: 'success',
            timeout: 12_000,
          });
          try {
            await fetch(
              `/api/movie-requests/${encodeURIComponent(item.requestId)}/ack-ready`,
              { method: 'POST' },
            );
          } catch {
            /* leave available for next poll / grace */
          }
          watch = removeMovieReadyWatch(watch, item.requestId);
          try {
            window.localStorage.setItem(
              MOVIE_READY_WATCH_STORAGE_KEY,
              serializeMovieReadyWatch(watch),
            );
          } catch {
            /* ignore */
          }
        }
      } catch {
        /* best-effort */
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

export default MovieReadyToastWatcher;
